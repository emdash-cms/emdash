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

/** Adds what the platform knows about a site to its status. */
export interface PlatformReader {
	/** The provider's name. */
	readonly provider: string;
	/**
	 * Whether the site's marker says it was removed, or `undefined` when the
	 * site's database wasn't read. `status` asks before it contacts the site.
	 * The site's database is read once, also for `read`.
	 */
	removed(site: FleetSite): Promise<boolean | undefined>;
	read(site: FleetSite, status: StatusSite): Promise<void>;
}

interface PlatformFacts {
	removed?: boolean;
	removedAt?: string;
	pendingMigrations?: number;
	step: SiteStep;
	error?: { code: string; message: string };
}

/** The migrations a database has applied: none when it has no migrations table yet. */
async function appliedMigrations(db: Kysely<Database>): Promise<Set<string>> {
	try {
		const { rows } = await sql<{
			name: string;
		}>`select ${sql.ref("name")} from ${sql.ref(MIGRATIONS_TABLE)}`.execute(db);
		return new Set(rows.map((row) => row.name));
	} catch (error) {
		if (error instanceof FleetProviderError) throw error;
		const tables = await db.introspection.getTables();
		if (tables.some((table) => table.name === MIGRATIONS_TABLE)) throw error;
		return new Set();
	}
}

/**
 * Reads, through the provider's database connection, whether a site was
 * removed and how many of its build's core migrations its database lacks.
 * `undefined` when the config names no provider or one of the provider's
 * credentials isn't set. Throws for a credential variable that is set but
 * empty or holds only whitespace, and passes on what the provider's
 * `withContext()` throws for a credential it refuses. It writes nothing and
 * starts no process.
 */
export function platformReader(fleet: LoadedFleet, env: FleetEnv): PlatformReader | undefined {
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
				`${name} is set but ${value === "" ? "empty" : "holds only whitespace"}. \`status\` reads each site's database with it for the ${unbound.name} provider: set it to the credential, or unset it to leave the MIGRATIONS and REMOVED columns out.`,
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
				facts.removed = false;
				if (
					marker &&
					marker !== "invalid" &&
					marker.fleet === fleet.name &&
					marker.key === site.key &&
					marker.removedAt
				) {
					facts.removed = true;
					facts.removedAt = marker.removedAt;
				}
				const build = site.layout === "shared" ? await buildOf(site) : undefined;
				if (build) {
					const applied = await appliedMigrations(db);
					facts.pendingMigrations = build.migrationNames.filter(
						(name) => !applied.has(name),
					).length;
				}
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
	const known = new Map<string, Promise<PlatformFacts>>();
	const factsOf = (site: FleetSite) => {
		let facts = known.get(site.key);
		if (!facts) {
			facts = readFacts(site);
			known.set(site.key, facts);
		}
		return facts;
	};

	return {
		provider: unbound.name,
		async removed(site) {
			return (await factsOf(site)).removed;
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
