import { dirname } from "node:path";

import type { Database } from "emdash";
import { sql, type Kysely } from "kysely";

import { projectDirectory, readProjectBuild, type ProjectBuild } from "./build.js";
import type { FleetSite, LoadedFleet } from "./config.js";
import type { FleetEnv } from "./env.js";
import { childEnvironment, FleetProviderError, siteSpec } from "./provider.js";
import { createRedactor, errorMessage } from "./redact.js";
import { readMarker } from "./site-database.js";
import type { StatusSite } from "./status.js";

const MIGRATIONS_TABLE = "_emdash_migrations";

/** Adds what the platform knows about a site to its status. */
export interface PlatformReader {
	/** The provider's name. */
	readonly provider: string;
	read(site: FleetSite, status: StatusSite): Promise<void>;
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
 * credentials isn't set. It writes nothing and starts no process.
 */
export function platformReader(fleet: LoadedFleet, env: FleetEnv): PlatformReader | undefined {
	const unbound = fleet.provider;
	if (!unbound || !unbound.credentialEnv.every((name) => env[name])) return undefined;
	const redact = createRedactor(unbound.credentialEnv.map((name) => env[name]));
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

	return {
		provider: unbound.name,
		async read(site, status) {
			if (refused) {
				status.steps.push({
					name: "platform",
					status: "skipped",
					detail: "not read after the rate limit",
				});
				return;
			}
			try {
				const db = await provider.connectDatabase(siteSpec(fleet, site));
				try {
					const marker = await readMarker(db);
					status.removed = false;
					if (
						marker &&
						marker !== "invalid" &&
						marker.fleet === fleet.name &&
						marker.key === site.key &&
						marker.removedAt
					) {
						status.removed = true;
						status.removedAt = marker.removedAt;
					}
					const build = site.layout === "shared" ? await buildOf(site) : undefined;
					if (build) {
						const applied = await appliedMigrations(db);
						status.pendingMigrations = build.migrationNames.filter(
							(name) => !applied.has(name),
						).length;
					}
				} finally {
					await db.destroy();
				}
				status.steps.push({ name: "platform", status: "done" });
			} catch (error) {
				const detail = redact(errorMessage(error));
				if (error instanceof FleetProviderError && error.code === "RATE_LIMITED") {
					refused = true;
					status.steps.push({ name: "platform", status: "failed", detail });
					status.status = "failed";
					status.error = { code: error.code, message: detail };
					return;
				}
				status.steps.push({
					name: "platform",
					status: "skipped",
					detail: `couldn't read the site's database: ${detail}`,
				});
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
