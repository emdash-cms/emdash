import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";

import type { I18nConfig } from "emdash";
import { z } from "zod";

import type { FleetSite, LoadedFleet } from "./config.js";
import { FleetUsageError } from "./errors.js";
import type { BuildInfo, FleetProvider } from "./provider.js";

const MIGRATION_MANIFEST = join(".emdash", "migrations.json");

// The project's locales as `astro build` records them: what setup needs to
// store seed content without its own locale in the project's default locale.
const i18nSchema = z.object({
	defaultLocale: z.string().min(1),
	locales: z.array(z.string().min(1)).min(1),
	localeAliases: z.record(z.string(), z.string()).optional(),
	fallback: z.record(z.string(), z.string()).optional(),
	prefixDefaultLocale: z.boolean().optional(),
});

const manifestSchema = z.object({
	emdashVersion: z.string().min(1).max(64),
	migrationSet: z.object({ names: z.array(z.string()) }),
	i18n: i18nSchema.nullable().optional(),
	externalAuth: z.boolean().optional(),
});

const packageSchema = z.object({ version: z.string() });

const emdashPackageSchema = z.object({ name: z.literal("emdash"), version: z.string() });

export interface ProjectBuild extends BuildInfo {
	/** How many core migrations the build knows. */
	migrations: number;
	/** Their names, in the order they run. */
	migrationNames: string[];
	/** The project's locales; `null` for a project without any, absent when the build doesn't say. */
	i18n?: I18nConfig | null;
	/** Whether the build signs people in through an external provider instead of EmDash's own sign-in; absent when the build doesn't say. */
	externalAuth?: boolean;
}

/** The directory of a site's Astro project: its `project`, relative to the fleet config. */
export function projectDirectory(fleet: LoadedFleet, site: FleetSite): string {
	return resolve(dirname(fleet.configPath), site.project ?? ".");
}

/**
 * Reads what a project's build says about itself from the migration manifest
 * that `astro build` writes. Stops when the project hasn't been built.
 */
export async function readProjectBuild(projectDir: string): Promise<ProjectBuild> {
	const path = join(projectDir, MIGRATION_MANIFEST);
	let text: string;
	try {
		text = await readFile(path, "utf8");
	} catch (error) {
		throw new FleetUsageError(
			"BUILD_MISSING",
			`${path} doesn't exist. Build the project in ${projectDir} first.`,
			{ cause: error },
		);
	}
	let manifest: z.infer<typeof manifestSchema>;
	try {
		manifest = manifestSchema.parse(JSON.parse(text));
	} catch (error) {
		throw new FleetUsageError(
			"BUILD_MISSING",
			`${path} isn't a migration manifest this version reads. Build the project in ${projectDir} again.`,
			{ cause: error },
		);
	}
	return {
		projectDir,
		version: manifest.emdashVersion,
		migrations: manifest.migrationSet.names.length,
		migrationNames: manifest.migrationSet.names,
		...(manifest.i18n === undefined ? {} : { i18n: manifest.i18n }),
		...(manifest.externalAuth === undefined ? {} : { externalAuth: manifest.externalAuth }),
	};
}

/**
 * The version of the package `name` in the `node_modules` of the project or
 * of a directory above it, or `undefined` when none has it.
 */
async function installedVersion(directory: string, name: string): Promise<string | undefined> {
	try {
		const manifest = packageSchema.parse(
			JSON.parse(await readFile(join(directory, "node_modules", name, "package.json"), "utf8")),
		);
		return manifest.version;
	} catch {
		const parent = dirname(directory);
		return parent === directory ? undefined : installedVersion(parent, name);
	}
}

/** Stops when the project was built with another version of the provider's package. */
export async function requireProviderVersion(
	provider: FleetProvider,
	build: ProjectBuild,
): Promise<void> {
	if (!provider.package) return;
	const { name, version } = provider.package;
	const installed = await installedVersion(build.projectDir, name);
	if (installed === version) return;
	throw new FleetUsageError(
		"PROVIDER_VERSION_MISMATCH",
		`The fleet config's provider comes from ${name} ${version}, and the project in ${build.projectDir} has ${installed ? `${name} ${installed}` : `no ${name}`} installed. Install the same version for both, then build the project again.`,
	);
}

/** The version of the `emdash` package that this tool runs setup with. */
export function toolEmdashVersion(): string {
	let directory = dirname(createRequire(import.meta.url).resolve("emdash"));
	for (;;) {
		try {
			return emdashPackageSchema.parse(
				JSON.parse(readFileSync(join(directory, "package.json"), "utf8")),
			).version;
		} catch (error) {
			const parent = dirname(directory);
			if (parent === directory) {
				throw new Error("The installed `emdash` package has no readable package.json.", {
					cause: error,
				});
			}
			directory = parent;
		}
	}
}

/**
 * Stops when the project was built with another `emdash` than this tool's.
 * Setup, the seed, the encryption key and the sign-in link run with the
 * tool's `emdash`, and the migrations with the project's.
 */
export function requireEmdashVersion(build: BuildInfo): void {
	const own = toolEmdashVersion();
	if (build.version === own) return;
	throw new FleetUsageError(
		"EMDASH_VERSION_MISMATCH",
		`The project in ${build.projectDir} was built with emdash ${build.version}, and emdash-fleet runs setup with emdash ${own}. Install the same emdash release for the tool and the project, then build the project again.`,
	);
}
