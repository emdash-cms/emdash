import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

import { z } from "zod";

import { outputTail, runProcess } from "./process.js";

const DEFAULT_TIMEOUT_MS = 20 * 60 * 1000;

export const RELEASE_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
export const DIST_TAG_PATTERN = /^[A-Za-z][A-Za-z0-9._-]*$/;
const PACKAGE_NAME_PATTERN = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;

const releaseSchema = z.string().max(64).regex(RELEASE_PATTERN);

const planSchema = z.object({
	packageManager: z.enum(["npm", "pnpm", "yarn", "bun"]),
	dependencies: z.array(
		z.object({
			name: z.string().max(214).regex(PACKAGE_NAME_PATTERN),
			fromVersion: releaseSchema,
			toVersion: releaseSchema,
		}),
	),
	migrations: z.object({ targetVersion: releaseSchema }),
});

export interface PackageChange {
	name: string;
	from: string;
	to: string;
}

export interface UpgradePlan {
	/** The `emdash` version the plan installs. */
	version: string;
	/** The package manager `upgrade-emdash` installs with. */
	packageManager: "npm" | "pnpm" | "yarn" | "bun";
	/** Empty: the project is already on the release. */
	changes: PackageChange[];
}

export interface UpgradeRun {
	/** The Astro project, with its dependencies installed. */
	projectDir: string;
	/** The npm dist-tag to install. Default: `latest`. */
	tag?: string;
	/** The whole environment of the `upgrade-emdash` process. */
	env: Record<string, string>;
	/** Hides every secret the command knows, in what `upgrade-emdash` printed before it's cut. */
	redact(text: string): string;
}

/** Reads and applies the update of one project. */
export interface Upgrader {
	plan(run: UpgradeRun): Promise<UpgradePlan>;
	apply(run: UpgradeRun): Promise<void>;
}

function bundledUpgradeEmdash(): string[] {
	const require = createRequire(import.meta.url);
	const manifestPath = require.resolve("upgrade-emdash/package.json");
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the manifest of the package this one depends on
	const manifest = require(manifestPath) as { bin: string };
	return [process.execPath, join(dirname(manifestPath), manifest.bin)];
}

function options(run: UpgradeRun): string[] {
	return ["--cwd", run.projectDir, ...(run.tag ? ["--to", run.tag] : [])];
}

/**
 * Runs `upgrade-emdash` as its own process: the release this package depends
 * on, unless `command` names another program to start it with.
 */
export function cliUpgrader(command?: string[], timeoutMs = DEFAULT_TIMEOUT_MS): Upgrader {
	const start = async (run: UpgradeRun, args: string[]) => {
		const [program, ...first] = command ?? bundledUpgradeEmdash();
		const output = await runProcess(program!, [...first, ...args, ...options(run)], {
			cwd: run.projectDir,
			env: run.env,
			timeoutMs,
		});
		if (output.code !== 0) {
			throw new Error(
				output.timedOut
					? "upgrade-emdash took too long"
					: outputTail(output, run.redact) || "upgrade-emdash failed",
			);
		}
		return output;
	};
	return {
		async plan(run) {
			const output = await start(run, ["--dry-run", "--json"]);
			let plan: z.infer<typeof planSchema>;
			try {
				plan = planSchema.parse(JSON.parse(output.stdout));
			} catch {
				throw new Error("upgrade-emdash printed a plan this version can't read");
			}
			return {
				version: plan.migrations.targetVersion,
				packageManager: plan.packageManager,
				changes: plan.dependencies.map((change) => ({
					name: change.name,
					from: change.fromVersion,
					to: change.toVersion,
				})),
			};
		},
		async apply(run) {
			await start(run, ["--yes"]);
		},
	};
}

/**
 * What a package manager needs to rewrite the lockfile where it would refuse
 * to: each one freezes the lockfile once it finds itself in CI.
 */
export const UNFROZEN_LOCKFILE: Record<string, string> = {
	npm_config_frozen_lockfile: "false",
	pnpm_config_frozen_lockfile: "false",
	YARN_ENABLE_IMMUTABLE_INSTALLS: "false",
};

/** The `emdash` version installed for a project, or `undefined` when none is. */
export async function installedEmdashVersion(
	projectDir: string,
	repositoryDir: string,
): Promise<string | undefined> {
	for (let current = projectDir; ; current = dirname(current)) {
		const manifest = join(current, "node_modules", "emdash", "package.json");
		if (existsSync(manifest)) {
			try {
				const version: unknown = Reflect.get(
					JSON.parse(await readFile(manifest, "utf8")),
					"version",
				);
				return typeof version === "string" ? version : undefined;
			} catch {
				return undefined;
			}
		}
		if (current === repositoryDir || dirname(current) === current) return undefined;
	}
}
