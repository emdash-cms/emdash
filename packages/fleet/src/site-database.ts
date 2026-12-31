import { randomUUID } from "node:crypto";

import { Role } from "@emdash-cms/auth";
import type { Database } from "emdash";
import { sql, type Kysely } from "kysely";
import { z } from "zod";

import { FLEET_NAME_PATTERN, SITE_KEY_PATTERN } from "./config.js";
import { FleetProviderError, type SiteSpec } from "./provider.js";

const MARKER_OPTION = "emdash:fleet";
const SETUP_COMPLETE_OPTION = "emdash:setup_complete";
const FIRST_DEPLOY_OPTION = "emdash:fleet-first-deploy";
/**
 * How long a claim on the first deploy counts after its last renewal. A run
 * that was killed leaves its claim behind.
 */
const FIRST_DEPLOY_CLAIM_MS = 10 * 60 * 1000;
const FIRST_DEPLOY_RENEWAL_MS = 2 * 60 * 1000;
/** The table the core migrations create before any other. */
const MIGRATIONS_TABLE = "_emdash_migrations";

const markerSchema = z.object({
	fleet: z.string().regex(FLEET_NAME_PATTERN),
	key: z.string().regex(SITE_KEY_PATTERN),
	origin: z.enum(["provisioned", "adopted"]),
	/** `repo` layout: the URL of the repository that the run which set the site up used. */
	repository: z.string().min(1).optional(),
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
 * wasn't its cause, and when the options table was lost, because the marker
 * is lost with it. Listing the tables first would cost a request per table on
 * a platform that reads each table's columns on its own.
 */
async function tablesAfterFailure(
	db: Kysely<Database>,
	failure: unknown,
	needed: string[],
): Promise<Set<string>> {
	if (failure instanceof FleetProviderError) throw failure;
	const tables = new Set((await db.introspection.getTables()).map((table) => table.name));
	if (needed.every((table) => tables.has(table))) throw failure;
	// The first migration creates `options` before it is recorded.
	if (tables.has(MIGRATIONS_TABLE) && !tables.has("options")) {
		const applied = await sql`SELECT name FROM ${sql.ref(MIGRATIONS_TABLE)} LIMIT 1`.execute(db);
		if (applied.rows.length > 0) throw failure;
	}
	return tables;
}

/**
 * Reads what the fleet commands need to know from a site's database, without
 * writing. Fails for a set-up site's database that lost one of the tables.
 */
export async function readSiteDatabase(db: Kysely<Database>): Promise<SiteDatabaseState> {
	try {
		return await readMigratedDatabase(db);
	} catch (error) {
		const tables = await tablesAfterFailure(db, error, ["options", "users", "credentials"]);
		// Both options are written once every core table exists.
		if (tables.has("options") && (await readOptions(db)).size > 0) throw error;
		return { ...EMPTY_STATE, foreign: tables.size > 0 && !tables.has(MIGRATIONS_TABLE) };
	}
}

/** The marker and whether setup is complete, as stored. */
async function readOptions(db: Kysely<Database>): Promise<Map<string, string>> {
	const options = await db
		.selectFrom("options")
		.select(["name", "value"])
		.where("name", "in", [MARKER_OPTION, SETUP_COMPLETE_OPTION])
		.execute();
	return new Map(options.map((option) => [option.name, option.value]));
}

async function readMigratedDatabase(db: Kysely<Database>): Promise<SiteDatabaseState> {
	const stored = await readOptions(db);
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

/**
 * Writes the marker of a site this fleet provisions, unless the database
 * already has one. The site's own marker gets the repository when it names
 * another or none.
 */
export async function writeProvisionedMarker(
	db: Kysely<Database>,
	site: SiteSpec,
	repository?: string,
): Promise<void> {
	const marker: FleetMarker = {
		fleet: site.fleet,
		key: site.key,
		origin: "provisioned",
		...(repository === undefined ? {} : { repository }),
	};
	await db
		.insertInto("options")
		.values({ name: MARKER_OPTION, value: JSON.stringify(marker) })
		.onConflict((conflict) => conflict.column("name").doNothing())
		.execute();
	if (repository === undefined) return;
	const stored = await readMarker(db);
	if (!stored || stored === "invalid" || stored.repository === repository) return;
	if (stored.fleet !== site.fleet || stored.key !== site.key) return;
	await db
		.updateTable("options")
		.set({ value: JSON.stringify({ ...stored, repository }) })
		.where("name", "=", MARKER_OPTION)
		.execute();
}

/** Whether the site's marker says that a run set the site up with this repository. */
export function markerNames(state: SiteDatabaseState | undefined, repository: string): boolean {
	const marker = state?.marker;
	return !!marker && marker !== "invalid" && marker.repository === repository;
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

const claimSchema = z.object({ run: z.string().min(1), until: z.string().min(1) });

export type FirstDeployClaim =
	| { release: () => Promise<void> }
	/** Another run holds the claim, at the latest until this time. */
	| { heldUntil: string };

/** The database's clock, which every run on a site shares, whatever its own machine's says. */
async function databaseTime(db: Kysely<Database>): Promise<number> {
	const { rows } = await sql<{ now: string | Date }>`SELECT CURRENT_TIMESTAMP AS now`.execute(db);
	const now = rows[0]!.now;
	// SQLite gives UTC as `YYYY-MM-DD HH:MM:SS`, PostgreSQL's driver a Date.
	return now instanceof Date ? now.getTime() : Date.parse(`${now.replace(" ", "T")}Z`);
}

function claimValue(run: string, now: number): string {
	return JSON.stringify({ run, until: new Date(now + FIRST_DEPLOY_CLAIM_MS).toISOString() });
}

// By run and not by value: a renewal can count although its answer got lost.
const claimOf = (run: string): string => `{"run":"${run}",%`;

async function deleteClaim(db: Kysely<Database>, run: string): Promise<void> {
	await db
		.deleteFrom("options")
		.where("name", "=", FIRST_DEPLOY_OPTION)
		.where("value", "like", claimOf(run))
		.execute();
}

/** Renews a run's claim until the returned function releases it. */
function keepClaim(db: Kysely<Database>, run: string): () => Promise<void> {
	let renewing = Promise.resolve();
	const renew = async (): Promise<void> => {
		await db
			.updateTable("options")
			.set({ value: claimValue(run, await databaseTime(db)) })
			.where("name", "=", FIRST_DEPLOY_OPTION)
			.where("value", "like", claimOf(run))
			.execute();
	};
	const timer = setInterval(() => {
		// The next renewal makes up for one that failed.
		renewing = renewing.then(renew).catch(() => undefined);
	}, FIRST_DEPLOY_RENEWAL_MS);
	timer.unref();
	return async () => {
		clearInterval(timer);
		await renewing;
		await deleteClaim(db, run);
	};
}

/**
 * Claims the deploy that sends a site its encryption key. A platform doesn't
 * show a secret before the deploy that sets it has ended, so two runs at once
 * would each send a key of their own, and what the site stored encrypted with
 * the first one couldn't be read any more. The claim is renewed until it is
 * released, because a deploy has no time limit. It doesn't cover a run that
 * can't renew it for as long as it lasts and then goes on, such as on a
 * computer that was asleep.
 */
export async function claimFirstDeploy(db: Kysely<Database>): Promise<FirstDeployClaim> {
	const run = randomUUID();
	try {
		return await takeClaim(db, run);
	} catch (error) {
		// The claim can be written although its answer got lost.
		await deleteClaim(db, run).catch(() => undefined);
		throw error;
	}
}

async function takeClaim(db: Kysely<Database>, run: string): Promise<FirstDeployClaim> {
	const now = await databaseTime(db);
	const own = claimValue(run, now);
	while (true) {
		// oxlint-disable-next-line no-await-in-loop -- each round acts on what the last one read
		await db
			.insertInto("options")
			.values({ name: FIRST_DEPLOY_OPTION, value: own })
			.onConflict((conflict) => conflict.column("name").doNothing())
			.execute();
		// oxlint-disable-next-line no-await-in-loop -- each round acts on what the last one read
		const stored = await db
			.selectFrom("options")
			.select("value")
			.where("name", "=", FIRST_DEPLOY_OPTION)
			.executeTakeFirst();
		if (stored?.value === own) {
			return { release: keepClaim(db, run) };
		}
		// The other run released its claim since the insert.
		if (!stored) continue;
		const held = claimSchema.safeParse(parseOption(stored.value));
		if (held.success && Date.parse(held.data.until) > now) return { heldUntil: held.data.until };
		// Of two runs that find the same ended claim, only one replaces it.
		// oxlint-disable-next-line no-await-in-loop -- each round acts on what the last one read
		await db
			.updateTable("options")
			.set({ value: own })
			.where("name", "=", FIRST_DEPLOY_OPTION)
			.where("value", "=", stored.value)
			.execute();
	}
}

export type Ownership =
	| { owned: true }
	/** `reason` completes "…, because the database <name> <reason>". `adoptable` says whether `adopt` takes the site as it is. */
	| { owned: false; reason: string; adoptable?: true };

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
			? {
					owned: false,
					reason: "holds a site that was set up without this fleet",
					adoptable: true,
				}
			: { owned: true };
	}
	if (marker.fleet !== site.fleet) {
		return { owned: false, reason: `belongs to the fleet "${marker.fleet}"` };
	}
	if (marker.key !== site.key) {
		return { owned: false, reason: `belongs to the site "${marker.key}"` };
	}
	if (marker.origin !== "provisioned") {
		return { owned: false, reason: "holds a site this fleet adopted", adoptable: true };
	}
	return { owned: true };
}
