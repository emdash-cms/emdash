import { dirname } from "node:path";

import type { Database } from "emdash";
import { sql, type Kysely } from "kysely";

import { projectDirectory, readProjectBuild, type ProjectBuild } from "./build.js";
import type { FleetSite, LoadedFleet } from "./config.js";
import type { FleetEnv } from "./env.js";
import { FleetUsageError } from "./errors.js";
import { childEnvironment, FleetProviderError, siteSpec } from "./provider.js";
import { createRedactor, errorMessage } from "./redact.js";
import type { SiteStep } from "./result.js";
import { readMarker } from "./site-database.js";
import { trimHttpWhitespace } from "./site-http.js";
import type { StatusSite } from "./status.js";

const MIGRATIONS_TABLE = "_emdash_migrations";
const READ_AGAIN_AFTER_MS = 5 * 60_000;

/** Ends the failure of a site that was asked without its stored headers. */
export const HEADERS_WITHHELD =
	"; the headers stored for the site weren't sent, because its database wasn't read, or isn't this site's. When the database has another name, set it under `resources` in the site's entry. When the site was removed, delete its entry";

/** Adds what the platform knows about a site to its status. */
export interface PlatformReader {
	/** The provider's name. */
	readonly provider: string;
	/**
	 * Whether the site's marker says it was removed, or `undefined` when the
	 * site's database wasn't read or holds a marker that isn't this site's.
	 * `status` asks before it contacts the site. A command that asks again
	 * more than five minutes after the site's database was read gets a new
	 * read, so a long wait learns of a removal. `read` takes the last one.
	 */
	removed(site: FleetSite): Promise<boolean | undefined>;
	/**
	 * The day the site's marker says it was removed, nothing for a site in
	 * service, or why the site's database wasn't read. Reads again as
	 * `removed` does.
	 */
	removal(site: FleetSite): Promise<{ removedAt?: string } | { unread: string }>;
	read(site: FleetSite, status: StatusSite): Promise<void>;
}

interface PlatformFacts {
	removed?: boolean;
	removedAt?: string;
	pendingMigrations?: number;
	step: SiteStep;
	error?: { code: string; message: string };
}

/**
 * The migrations a database has applied. Without a migrations table it is
 * `"empty"` for a database with no tables and `"foreign"` for one that holds
 * something else.
 */
async function appliedMigrations(db: Kysely<Database>): Promise<Set<string> | "empty" | "foreign"> {
	try {
		const { rows } = await sql<{
			name: string;
		}>`select ${sql.ref("name")} from ${sql.ref(MIGRATIONS_TABLE)}`.execute(db);
		return new Set(rows.map((row) => row.name));
	} catch (error) {
		if (error instanceof FleetProviderError) throw error;
		const tables = await db.introspection.getTables();
		if (tables.some((table) => table.name === MIGRATIONS_TABLE)) throw error;
		return tables.length > 0 ? "foreign" : "empty";
	}
}

/**
 * Reads, through the provider's database connection, whether a site was
 * removed and how many of its build's core migrations its database lacks.
 * `undefined` when the config names no provider or one of the provider's
 * credentials isn't set. Throws for a credential variable that is set but
 * empty or holds only whitespace, and passes on what the provider's
 * `withContext()` throws for a credential it refuses. It writes nothing and
 * starts no process. `use` ends the message about a blank credential: what
 * the command reads with it, and what leaving it unset means. `now` is the
 * clock that says how old a read is.
 */
export function platformReader(
	fleet: LoadedFleet,
	env: FleetEnv,
	use = (provider: string) =>
		`\`status\` reads each site's database with it for the ${provider} provider: set it to the credential, or unset it to leave the MIGRATIONS and REMOVED columns out.`,
	now: () => number = Date.now,
): PlatformReader | undefined {
	const unbound = fleet.provider;
	if (!unbound) return undefined;
	const credentials: string[] = [];
	let unset = false;
	for (const name of unbound.credentialEnv) {
		const value = env[name];
		if (value === undefined) {
			unset = true;
		} else if (trimHttpWhitespace(value)) {
			credentials.push(value);
		} else {
			throw new FleetUsageError(
				"CREDENTIAL_MISSING",
				`${name} is set but ${value === "" ? "empty" : "holds only whitespace"}. ${use(unbound.name)}`,
			);
		}
	}
	if (unset) return undefined;
	const redact = createRedactor(credentials);
	const provider = unbound.withContext({
		env,
		fleetDir: dirname(fleet.configPath),
		processEnv: childEnvironment(fleet, env, []),
		dryRun: true,
		log: () => {},
		redact,
	});
	const builds = new Map<string, Promise<ProjectBuild | undefined>>();
	const buildOf = (site: FleetSite) => {
		const directory = projectDirectory(fleet, site);
		let build = builds.get(directory);
		if (!build) {
			build = readProjectBuild(directory).catch(() => undefined);
			builds.set(directory, build);
		}
		return build;
	};
	let refused = false;

	const readFacts = async (site: FleetSite): Promise<PlatformFacts> => {
		if (refused) {
			return {
				step: { name: "platform", status: "skipped", detail: "not read after the rate limit" },
			};
		}
		const facts: PlatformFacts = { step: { name: "platform", status: "done" } };
		try {
			const db = await provider.connectDatabase(siteSpec(fleet, site));
			try {
				const marker = await readMarker(db);
				const holds =
					marker === "invalid"
						? "a fleet marker this version can't read"
						: marker && (marker.fleet !== fleet.name || marker.key !== site.key)
							? "another site's fleet marker"
							: undefined;
				if (marker === "invalid" || holds) {
					facts.step = {
						name: "platform",
						status: "skipped",
						detail: `the site's database holds ${holds}, so it isn't known whether the site was removed`,
					};
					return facts;
				}
				if (marker?.removedAt) {
					facts.removed = true;
					facts.removedAt = marker.removedAt;
				}
				const build = site.layout === "shared" ? await buildOf(site) : undefined;
				const applied = build || !marker ? await appliedMigrations(db) : undefined;
				if (build && applied !== undefined && applied !== "foreign") {
					facts.pendingMigrations =
						applied === "empty"
							? build.migrationNames.length
							: build.migrationNames.filter((name) => !applied.has(name)).length;
				}
				if (!marker && (applied === "empty" || applied === "foreign")) {
					facts.step = {
						name: "platform",
						status: "skipped",
						detail:
							"the site's database doesn't have EmDash's tables, so it isn't known whether the site was removed",
					};
					return facts;
				}
				facts.removed ??= false;
			} finally {
				await db.destroy();
			}
		} catch (error) {
			const detail = redact(errorMessage(error));
			if (error instanceof FleetProviderError && error.code === "RATE_LIMITED") {
				refused = true;
				facts.step = { name: "platform", status: "failed", detail };
				facts.error = { code: error.code, message: detail };
			} else {
				facts.step = {
					name: "platform",
					status: "skipped",
					detail: `couldn't read the site's database: ${detail}`,
				};
			}
		}
		return facts;
	};
	const known = new Map<string, { at: number; facts: Promise<PlatformFacts> }>();
	const factsOf = (site: FleetSite, maxAgeMs = Infinity) => {
		const last = known.get(site.key);
		if (last && now() - last.at <= maxAgeMs) return last.facts;
		const facts = readFacts(site);
		known.set(site.key, { at: now(), facts });
		return facts;
	};

	return {
		provider: unbound.name,
		async removed(site) {
			return (await factsOf(site, READ_AGAIN_AFTER_MS)).removed;
		},
		async removal(site) {
			const facts = await factsOf(site, READ_AGAIN_AFTER_MS);
			if (facts.removed === undefined) {
				return { unread: facts.step.detail ?? "the site's database wasn't read" };
			}
			return facts.removedAt === undefined ? {} : { removedAt: facts.removedAt };
		},
		async read(site, status) {
			const facts = await factsOf(site);
			if (facts.removed !== undefined) status.removed = facts.removed;
			if (facts.removedAt !== undefined) status.removedAt = facts.removedAt;
			if (facts.pendingMigrations !== undefined) {
				status.pendingMigrations = facts.pendingMigrations;
			}
			status.steps.push(facts.step);
			if (facts.error) {
				status.status = "failed";
				status.error = facts.error;
				return;
			}
			const answersAsEmdash = status.steps.some(
				(step) => step.name === "health" && step.status === "done",
			);
			if (status.removed && !answersAsEmdash) {
				status.status = "skipped";
				delete status.error;
				status.steps = [
					{ name: "health", status: "skipped", detail: `removed on ${status.removedAt}` },
					...status.steps.filter((step) => step.name === "platform"),
				];
			}
		},
	};
}
