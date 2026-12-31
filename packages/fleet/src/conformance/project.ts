import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import type { Database } from "emdash";
import { getMigrationStatus, MIGRATION_NAMES, runMigrations } from "emdash/db";
import type { Kysely } from "kysely";

import { toolEmdashVersion } from "../build.js";
import type { Migrator } from "../migrate.js";
import type { SiteSpec } from "../provider.js";
import type { TemplateSource } from "../template.js";

/**
 * The `emdash` version the fixture project's build reports: the version this
 * tool runs setup with, as `provision` requires of a project.
 */
export const FIXTURE_VERSION = toolEmdashVersion();

function migrationManifest(externalAuth: boolean | null): string {
	return JSON.stringify({
		schemaVersion: 1,
		emdashVersion: FIXTURE_VERSION,
		migrationSet: { names: MIGRATION_NAMES, fingerprint: "0".repeat(64) },
		i18n: null,
		...(externalAuth === null ? {} : { externalAuth }),
		database: { type: "sqlite", executorEntrypoint: "fixture", executorConfig: {} },
	});
}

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
	await writeFile(join(projectDir, ".emdash", "migrations.json"), migrationManifest(externalAuth));
}

/** The commit the fixture template's ref resolves to. */
export const TEMPLATE_FIXTURE_COMMIT = "4f6d1c0a9be27c35a1d08e6f7b2c9d4e5a6b7c8d";

/**
 * The files of a template for a `repo` site, by path. It has no dependencies,
 * so npm installs it without the network, and its `build` script writes the
 * manifest of core migrations as a real build does.
 */
export function templateFixtureFiles(): Record<string, string> {
	return {
		".gitignore": "node_modules\ndist\n.emdash/migrations.json\n",
		".npmrc": "audit=false\nfund=false\nupdate-notifier=false\noffline=true\n",
		"package.json": `${JSON.stringify(
			{
				name: "fleet-template-site",
				version: "1.0.0",
				private: true,
				type: "module",
				packageManager: "npm@10.9.0",
				scripts: { build: "node build.mjs" },
			},
			null,
			"\t",
		)}\n`,
		"build.mjs": [
			'import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";',
			'mkdirSync(".emdash", { recursive: true });',
			'copyFileSync("migrations.fixture.json", ".emdash/migrations.json");',
			'mkdirSync("dist", { recursive: true });',
			'writeFileSync("dist/built.txt", "built\\n");',
			"",
		].join("\n"),
		"migrations.fixture.json": migrationManifest(false),
		"src/pages/index.astro": "<h1>A new site</h1>\n",
	};
}

/** A template source that writes `files` where giget would download a template. */
export function fixtureTemplates(
	files: Record<string, string> = templateFixtureFiles(),
): TemplateSource {
	return {
		resolve: async () => TEMPLATE_FIXTURE_COMMIT,
		async download(_template, directory) {
			for (const [path, content] of Object.entries(files)) {
				// oxlint-disable-next-line no-await-in-loop -- a handful of fixture files
				await mkdir(dirname(join(directory, path)), { recursive: true });
				// oxlint-disable-next-line no-await-in-loop -- a handful of fixture files
				await writeFile(join(directory, path), content);
			}
		},
	};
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
