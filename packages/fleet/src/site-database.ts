import { Role } from "@emdash-cms/auth";
import type { Database } from "emdash";
import type { Kysely } from "kysely";
import { z } from "zod";

import { FLEET_NAME_PATTERN, SITE_KEY_PATTERN } from "./config.js";
import { FleetProviderError, type SiteSpec } from "./provider.js";

const MARKER_OPTION = "emdash:fleet";
const SETUP_COMPLETE_OPTION = "emdash:setup_complete";
/** The table the core migrations create before any other. */
const MIGRATIONS_TABLE = "_emdash_migrations";

const markerSchema = z.object({
	fleet: z.string().regex(FLEET_NAME_PATTERN),
	key: z.string().regex(SITE_KEY_PATTERN),
	origin: z.enum(["provisioned", "adopted"]),
	removedAt: z.string().min(1).optional(),
});

/** The option `emdash:fleet` in a site's database: which fleet and key the site belongs to. */
export type FleetMarker = z.infer<typeof markerSchema>;

export interface SiteUser {
	id: string;
	email: string;
	isAdmin: boolean;
	signedIn: boolean;
}

export interface SiteDatabaseState {
	/** Whether the core migrations have created the tables this reads. */
	migrated: boolean;
	/** The database holds tables, and the core migrations created none of them. */
	foreign: boolean;
	/** `"invalid"`: the option exists and doesn't hold a marker. */
	marker: FleetMarker | "invalid" | null;
	setupComplete: boolean;
	/** At most three users: enough to tell none, one and several apart. */
	users: SiteUser[];
	/** Whether the first Admin among `users` has registered a passkey. */
	adminHasPasskey: boolean;
}

const EMPTY_STATE: SiteDatabaseState = {
	migrated: false,
	foreign: false,
	marker: null,
	setupComplete: false,
	users: [],
	adminHasPasskey: false,
};

function parseOption(value: string | undefined): unknown {
	if (value === undefined) return undefined;
	try {
		return JSON.parse(value);
	} catch {
		return undefined;
	}
}

function parseMarker(value: string | undefined): FleetMarker | "invalid" | null {
	if (value === undefined) return null;
	const parsed = markerSchema.safeParse(parseOption(value));
	return parsed.success ? parsed.data : "invalid";
}

/**
 * The names of the database's tables, after a query failed. Rethrows the
 * failure when every table in `needed` exists, because a missing table then
 * wasn't its cause. Listing the tables first would cost a request per table
 * on a platform that reads each table's columns on its own.
 */
async function tablesAfterFailure(
	db: Kysely<Database>,
	failure: unknown,
	needed: string[],
): Promise<Set<string>> {
	if (failure instanceof FleetProviderError) throw failure;
	const tables = new Set((await db.introspection.getTables()).map((table) => table.name));
	if (needed.every((table) => tables.has(table))) throw failure;
	return tables;
}

/** Reads what the fleet commands need to know from a site's database, without writing. */
export async function readSiteDatabase(db: Kysely<Database>): Promise<SiteDatabaseState> {
	try {
		return await readMigratedDatabase(db);
	} catch (error) {
		const tables = await tablesAfterFailure(db, error, ["options", "users", "credentials"]);
		return { ...EMPTY_STATE, foreign: tables.size > 0 && !tables.has(MIGRATIONS_TABLE) };
	}
}

async function readMigratedDatabase(db: Kysely<Database>): Promise<SiteDatabaseState> {
	const options = await db
		.selectFrom("options")
		.select(["name", "value"])
		.where("name", "in", [MARKER_OPTION, SETUP_COMPLETE_OPTION])
		.execute();
	const stored = new Map(options.map((option) => [option.name, option.value]));
	const setupComplete = parseOption(stored.get(SETUP_COMPLETE_OPTION));

	const rows = await db
		.selectFrom("users")
		.select(["id", "email", "role", "last_login_at"])
		.orderBy("created_at")
		.orderBy("id")
		.limit(3)
		.execute();
	const users = rows.map((row) => ({
		id: row.id,
		email: row.email,
		isAdmin: row.role === Role.ADMIN,
		signedIn: row.last_login_at !== null,
	}));

	const admin = users.find((user) => user.isAdmin);
	const passkey = admin
		? await db
				.selectFrom("credentials")
				.select("id")
				.where("user_id", "=", admin.id)
				.limit(1)
				.executeTakeFirst()
		: undefined;

	return {
		migrated: true,
		foreign: false,
		marker: parseMarker(stored.get(MARKER_OPTION)),
		setupComplete: setupComplete === true || setupComplete === "true",
		users,
		adminHasPasskey: passkey !== undefined,
	};
}

/** The Admin with this address in a database that has the core tables, and whether they have a passkey. */
export async function readAdmin(
	db: Kysely<Database>,
	email: string,
): Promise<{ id: string; email: string; hasPasskey: boolean } | undefined> {
	const row = await db
		.selectFrom("users")
		.leftJoin("credentials", "credentials.user_id", "users.id")
		.select(["users.id", "users.email", "credentials.id as credential"])
		.where("users.email", "=", email)
		.where("users.role", "=", Role.ADMIN)
		.limit(1)
		.executeTakeFirst();
	return row && { id: row.id, email: row.email, hasPasskey: row.credential !== null };
}

/** Reads only the marker. `null` also when the database has no options table yet. */
export async function readMarker(db: Kysely<Database>): Promise<FleetMarker | "invalid" | null> {
	try {
		const row = await db
			.selectFrom("options")
			.select("value")
			.where("name", "=", MARKER_OPTION)
			.executeTakeFirst();
		return parseMarker(row?.value);
	} catch (error) {
		await tablesAfterFailure(db, error, ["options"]);
		return null;
	}
}

/** Writes the marker of a site this fleet provisions, unless the database already has one. */
export async function writeProvisionedMarker(db: Kysely<Database>, site: SiteSpec): Promise<void> {
	const marker: FleetMarker = { fleet: site.fleet, key: site.key, origin: "provisioned" };
	await db
		.insertInto("options")
		.values({ name: MARKER_OPTION, value: JSON.stringify(marker) })
		.onConflict((conflict) => conflict.column("name").doNothing())
		.execute();
}

/**
 * Records in the marker that the site was removed. A site without a marker
 * gets one with the origin `adopted`. A marker that already says the site was
 * removed keeps its date. Returns the date the marker holds afterwards.
 */
export async function markRemoved(
	db: Kysely<Database>,
	site: SiteSpec,
	removedAt: string,
): Promise<string> {
	const existing = await readMarker(db);
	if (existing === "invalid") {
		throw new Error("The database holds a fleet marker this version can't read.");
	}
	if (existing?.removedAt) return existing.removedAt;
	const marker: FleetMarker = existing
		? { ...existing, removedAt }
		: { fleet: site.fleet, key: site.key, origin: "adopted", removedAt };
	const value = JSON.stringify(marker);
	await db
		.insertInto("options")
		.values({ name: MARKER_OPTION, value })
		.onConflict((conflict) => conflict.column("name").doUpdateSet({ value }))
		.execute();
	return removedAt;
}

/** Takes the removal out of the marker. Returns the date it held, or `undefined` when the site wasn't removed. */
export async function clearRemoved(db: Kysely<Database>): Promise<string | undefined> {
	const existing = await readMarker(db);
	if (!existing || existing === "invalid" || !existing.removedAt) return undefined;
	const { removedAt, ...marker } = existing;
	await db
		.updateTable("options")
		.set({ value: JSON.stringify(marker) })
		.where("name", "=", MARKER_OPTION)
		.execute();
	return removedAt;
}

export type Ownership =
	| { owned: true }
	/** `reason` completes "…, because the database <name> <reason>". */
	| { owned: false; reason: string };

/**
 * Whether `provision` may work on a database it found under the site's name.
 * A database nobody has set up belongs to whoever provisions it first.
 */
export function checkOwnership(site: SiteSpec, state: SiteDatabaseState): Ownership {
	const { marker } = state;
	if (state.foreign) {
		return { owned: false, reason: "holds tables that aren't an EmDash site's" };
	}
	if (marker === "invalid") {
		return { owned: false, reason: "holds a fleet marker this version can't read" };
	}
	if (marker === null) {
		return state.setupComplete
			? { owned: false, reason: "holds a site that was set up without this fleet" }
			: { owned: true };
	}
	if (marker.fleet !== site.fleet) {
		return { owned: false, reason: `belongs to the fleet "${marker.fleet}"` };
	}
	if (marker.key !== site.key) {
		return { owned: false, reason: `belongs to the site "${marker.key}"` };
	}
	if (marker.origin !== "provisioned") {
		return { owned: false, reason: "holds a site this fleet adopted" };
	}
	return { owned: true };
}
