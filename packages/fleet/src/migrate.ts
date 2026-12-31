import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";

import { z } from "zod";

import { FleetProviderError, type SiteSpec } from "./provider.js";
import { onStopSignal } from "./stop-signals.js";

const MAX_OUTPUT_BYTES = 16 * 1024 * 1024;
const STDERR_TAIL_LINES = 5;
const STDERR_LINE_CHARACTERS = 500;
/** How much of a cut line comes from its end, where a message says why it failed. */
const STDERR_LINE_END_CHARACTERS = 200;
// The Cloudflare provider's pattern for a deploy: only phrasings that name the API's
// rate limit, since a bare 429, 971 or "rate limit" turns up in other output.
const RATE_LIMIT_PATTERN =
	/\b(?:HTTP|status)"?:? ?429\b|\[code: 971\]|Cloudflare API rate limit reached|rate limit exceeded|too many requests|throttling your request speed/i;

export interface MigrationRun {
	site: SiteSpec;
	/** The built project whose `emdash` runs the migrations. */
	projectDir: string;
	/** The provider's arguments for the site's database. */
	target: string[];
	/** The environment of the `emdash migrate` process. */
	env: Record<string, string>;
	/** Hides every secret the command knows, in what `emdash migrate` printed before it's cut. */
	redact(text: string): string;
}

export interface MigrationState {
	pending: number;
	/** The pending migrations, in the order they would run. */
	names: string[];
	/** Migrations in the database that the build doesn't know. Left out when the migrator can't tell. */
	unknownApplied?: string[];
	/** Identifies the database; `apply` passes it back so it can't run against another one. */
	fingerprint?: string;
}

/** Runs the core migrations of a project's build against a site's database. */
export interface Migrator {
	status(run: MigrationRun): Promise<MigrationState>;
	apply(run: MigrationRun, state: MigrationState): Promise<{ applied: number }>;
	/** Compares the database with the build after a deploy, and changes nothing. */
	check(run: MigrationRun): Promise<MigrationCheck>;
}

export interface MigrationCheck {
	/** Migrations of the build that the database doesn't have. */
	pending: string[];
	/** Migrations in the database that the build doesn't know. */
	unknownApplied: string[];
}

/** The exit codes of `emdash migrate --check` that come with a report. */
const CHECK_PENDING = 2;
const CHECK_UNKNOWN_APPLIED = 3;

const reportSchema = z.object({
	target: z.object({ fingerprint: z.string().min(1) }),
	pending: z.array(z.string()),
	unknownApplied: z.array(z.string()).default([]),
	executed: z.array(z.string()),
});

function tail(text: string): string {
	return text.trim().split("\n").slice(-STDERR_TAIL_LINES).join("\n");
}

/** Cuts the middle out of each line that is longer than a message can carry. */
function shortLines(text: string): string {
	return text
		.split("\n")
		.map((line) =>
			line.length > STDERR_LINE_CHARACTERS
				? `${line.slice(0, STDERR_LINE_CHARACTERS - STDERR_LINE_END_CHARACTERS)}...${line.slice(-STDERR_LINE_END_CHARACTERS)}`
				: line,
		)
		.join("\n");
}

const PROJECT_ROOT_MARKERS = [
	"pnpm-lock.yaml",
	"package-lock.json",
	"yarn.lock",
	"bun.lock",
	"bun.lockb",
	".git",
];

/** The nearest of `directory` and the directories above it that holds a lockfile or `.git`. */
function projectRoot(directory: string): string | undefined {
	if (PROJECT_ROOT_MARKERS.some((marker) => existsSync(join(directory, marker)))) return directory;
	const parent = dirname(directory);
	return parent === directory ? undefined : projectRoot(parent);
}

/**
 * The directory of the package `name` in the `node_modules` of `directory` or
 * of a directory above it, up to the project's root: the nearest directory
 * with a lockfile or `.git`, such as a workspace's root. Without one, only
 * `directory` itself, so a package in a shared directory above the project
 * never runs. Not `createRequire`: it also searches `NODE_PATH`, which pnpm's
 * command shims set to the workspace's hoisted packages, so a project without
 * `emdash` would run another copy.
 */
function installedPackage(directory: string, name: string): string | undefined {
	const root = projectRoot(directory) ?? directory;
	for (let current = directory; ; current = dirname(current)) {
		const candidate = join(current, "node_modules", name);
		if (existsSync(join(candidate, "package.json"))) return candidate;
		if (current === root) return undefined;
	}
}

function runEmdashMigrate(
	run: MigrationRun,
	args: string[],
	reportingExitCodes: number[] = [],
): Promise<z.infer<typeof reportSchema>> {
	let cli: string;
	try {
		const emdash = installedPackage(resolve(run.projectDir), "emdash");
		if (!emdash) throw new Error("emdash isn't installed");
		// From inside the package, `emdash/cli` resolves through its own exports.
		cli = createRequire(join(emdash, "package.json")).resolve("emdash/cli");
	} catch (error) {
		throw new Error(
			`${run.projectDir} has no \`emdash\` installed. Install the project's dependencies first.`,
			{ cause: error },
		);
	}
	return new Promise((resolveReport, reject) => {
		const running = new AbortController();
		const unregister = onStopSignal(() => running.abort());
		execFile(
			process.execPath,
			[cli, "migrate", ...args, ...run.target, "--json"],
			{
				cwd: run.projectDir,
				env: run.env,
				maxBuffer: MAX_OUTPUT_BYTES,
				signal: running.signal,
			},
			(error, stdout, stderr) => {
				unregister();
				if (error && !reportingExitCodes.some((code) => code === error.code)) {
					const printed = run.redact(stderr);
					const said = tail(printed);
					reject(
						RATE_LIMIT_PATTERN.test(printed)
							? new FleetProviderError(
									"RATE_LIMITED",
									`emdash migrate failed for the platform's rate limit. Run the command again in a few minutes. It printed: ${shortLines(said)}`,
								)
							: new Error(
									`emdash migrate failed: ${shortLines(said) || run.redact(error.message)}`,
								),
					);
					return;
				}
				try {
					resolveReport(reportSchema.parse(JSON.parse(stdout)));
				} catch {
					reject(new Error("emdash migrate printed a report this version can't read."));
				}
			},
		);
	});
}

/** Runs `emdash migrate` from the project's own `emdash`, as its own process. */
export const cliMigrator: Migrator = {
	async status(run) {
		const report = await runEmdashMigrate(run, ["--status"]);
		return {
			pending: report.pending.length,
			names: report.pending,
			unknownApplied: report.unknownApplied,
			fingerprint: report.target.fingerprint,
		};
	},
	async apply(run, state) {
		const report = await runEmdashMigrate(
			run,
			state.fingerprint ? ["--expected-target-fingerprint", state.fingerprint] : [],
		);
		return { applied: report.executed.length };
	},
	async check(run) {
		const report = await runEmdashMigrate(run, ["--check"], [CHECK_PENDING, CHECK_UNKNOWN_APPLIED]);
		return { pending: report.pending, unknownApplied: report.unknownApplied };
	},
};
