import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import type { Database } from "emdash";
import { getMigrationStatus, MIGRATION_NAMES, runMigrations } from "emdash/db";
import type { Kysely } from "kysely";

import { toolEmdashVersion } from "../build.js";
import type { Migrator } from "../migrate.js";
import type { SiteSpec } from "../provider.js";

/**
 * The `emdash` version the fixture project's build reports: the version this
 * tool runs setup with, as `provision` requires of a project.
 */
export const FIXTURE_VERSION = toolEmdashVersion();

/**
 * Writes what the fleet commands read from a built project: its manifest of
 * core migrations. The project has no seed file, so setup applies the default
 * seed. A provider's harness adds its own build output. The build uses EmDash's
 * own sign-in; `null` for `externalAuth` stands for a build that doesn't say.
 */
export async function writeProjectFixture(
	projectDir: string,
	externalAuth: boolean | null = false,
): Promise<void> {
	await mkdir(join(projectDir, ".emdash"), { recursive: true });
	await writeFile(
		join(projectDir, "package.json"),
		JSON.stringify({ name: "fleet-conformance-site", private: true, type: "module" }),
	);
	await writeFile(
		join(projectDir, ".emdash", "migrations.json"),
		JSON.stringify({
			schemaVersion: 1,
			emdashVersion: FIXTURE_VERSION,
			migrationSet: { names: MIGRATION_NAMES, fingerprint: "0".repeat(64) },
			i18n: null,
			...(externalAuth === null ? {} : { externalAuth }),
			database: { type: "sqlite", executorEntrypoint: "fixture", executorConfig: {} },
		}),
	);
}

/**
 * Applies the core migrations through the provider's own database
 * connection, where `emdash migrate` would run as a process of its own.
 */
export function connectionMigrator(
	connect: (site: SiteSpec) => Promise<Kysely<Database>>,
): Migrator {
	const withDatabase = async <Result>(
		site: SiteSpec,
		run: (db: Kysely<Database>) => Promise<Result>,
	) => {
		const db = await connect(site);
		try {
			return await run(db);
		} finally {
			await db.destroy();
		}
	};
	return {
		status: ({ site }) =>
			withDatabase(site, async (db) => {
				const { pending } = await getMigrationStatus(db);
				return { pending: pending.length, names: pending };
			}),
		apply: ({ site }) =>
			withDatabase(site, async (db) => ({ applied: (await runMigrations(db)).applied.length })),
		check: ({ site }) =>
			withDatabase(site, async (db) => ({
				pending: (await getMigrationStatus(db)).pending,
				unknownApplied: [],
			})),
	};
}
