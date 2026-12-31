#!/usr/bin/env node
import { createInterface } from "node:readline/promises";
import { format, inspect, parseArgs } from "node:util";

import { defineCommand, renderUsage, runCommand, showUsage, type CommandDef } from "citty";

import { adopt } from "./adopt.js";
import { CONFIG_FILE_NAME, FleetConfigError, loadFleetConfig, type LoadedFleet } from "./config.js";
import { deploy, type DeployResult } from "./deploy.js";
import { loadFleetEnv, type FleetEnv } from "./env.js";
import { FleetUsageError } from "./errors.js";
import { list, type ListedSite } from "./list.js";
import { FleetProviderError } from "./provider.js";
import { provision } from "./provision.js";
import { abandon, reconcile, type ReconcileResult } from "./reconcile.js";
import { remove, type RemovedSite } from "./remove.js";
import { RepositoryHostError } from "./repository-host.js";
import { restore, type RestoredSite } from "./restore.js";
import type { CommandResult, SiteResult, SiteStep } from "./result.js";
import { status, type StatusResult, type StatusSite } from "./status.js";
import { printableJson, printsSignInLink, withoutControlCharacters } from "./terminal.js";
import { update, updateExitCode, type UpdateResult } from "./update.js";
import { parseWaveSize, readSiteOrder } from "./waves.js";

const EXIT_DONE = 0;
const EXIT_FAILED = 1;
const EXIT_USAGE = 2;
const EXIT_WAITING = 3;

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const WHITESPACE_PATTERN = /\s+/g;

const commonArgs = {
	config: {
		type: "string",
		valueHint: "path",
		description: `Path of the fleet config (default: ${CONFIG_FILE_NAME} in the working directory)`,
	},
	json: {
		type: "boolean",
		description: "Print the result as JSON",
	},
} as const;

const selectionArgs = {
	site: {
		type: "string",
		valueHint: "key",
		description: "Select a site by its key (repeatable)",
	},
	group: {
		type: "string",
		valueHint: "name",
		description: "Select the sites in a group (repeatable)",
	},
	all: {
		type: "boolean",
		description: "Select every site",
	},
} as const;

const envArgs = {
	"env-file": {
		type: "string",
		valueHint: "path",
		description:
			"Read credentials from this file instead of .env and .env.local beside the config (repeatable)",
	},
} as const;

const keyArgs = {
	key: {
		type: "positional",
		valueHint: "key",
		description: "The site's key in the fleet config",
		required: false,
	},
} as const;

const signInArgs = {
	"external-auth": {
		type: "boolean",
		description:
			"The project signs users in through an external provider, such as Cloudflare Access, so the Admin gets no sign-in link (default: what the build says)",
	},
	"print-sign-in-link": {
		type: "boolean",
		description:
			"Print the Admin's one-time sign-in link also in a CI job or without an interactive terminal",
	},
	"link-ttl": {
		type: "string",
		valueHint: "duration",
		description: "How long the sign-in link is valid, such as 30m or 4h (default: 1h, at most 24h)",
	},
} as const;

const REPEATABLE_OPTIONS = new Set(["site", "group", "env-file", "pass-env"]);
const LINK_TTL_PATTERN = /^(\d{1,4})(m|h)$/;
const TIMEOUT_PATTERN = /^([1-9]\d{0,4})(s|m|h)$/;
const TIMEOUT_UNIT_SECONDS = { s: 1, m: 60, h: 3600 };
const MAX_TIMEOUT_SECONDS = 24 * 60 * 60;

const waveArgs = {
	"wave-size": {
		type: "string",
		valueHint: "count",
		description: "How many sites run at the same time (default: 1)",
	},
	order: {
		type: "string",
		valueHint: "file",
		description:
			"A file with one site key per line: those sites go first, in that order (default: the config's order)",
	},
} as const;

type OptionValues = Record<string, string | boolean | (string | boolean)[] | undefined>;

interface ParsedArgs {
	values: OptionValues;
	positionals: string[];
}

function repeated(data: unknown, name: string): string[] {
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- run() passes the parsed arguments as the command's data
	const value = (data as ParsedArgs | undefined)?.values[name];
	return Array.isArray(value) ? value.filter((item) => typeof item === "string") : [];
}

function siteKey(data: unknown): string {
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- run() passes the parsed arguments as the command's data
	return (data as ParsedArgs).positionals[0]!;
}

function linkTtlSeconds(value: string | undefined): number | undefined {
	if (value === undefined) return undefined;
	const match = LINK_TTL_PATTERN.exec(value);
	if (!match) {
		throw new FleetUsageError(
			"OPTION_INVALID",
			`--link-ttl takes minutes or hours, such as 30m or 4h, not "${value}".`,
		);
	}
	return Number(match[1]) * (match[2] === "h" ? 3600 : 60);
}

function timeoutMilliseconds(value: string | undefined): number | undefined {
	if (value === undefined) return undefined;
	const match = TIMEOUT_PATTERN.exec(value);
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the pattern allows only these units
	const seconds = match ? Number(match[1]) * TIMEOUT_UNIT_SECONDS[match[2] as "s" | "m" | "h"] : 0;
	if (seconds < 1 || seconds > MAX_TIMEOUT_SECONDS) {
		throw new FleetUsageError(
			"OPTION_INVALID",
			`--timeout takes seconds, minutes or hours, such as 90s, 5m or 1h, up to 24h, not "${value}".`,
		);
	}
	return seconds * 1000;
}

async function loadEnv(fleet: LoadedFleet, data: unknown): Promise<FleetEnv> {
	const loaded = await loadFleetEnv(fleet, { envFiles: repeated(data, "env-file") });
	if (loaded.files.length > 0) {
		process.stderr.write(`emdash-fleet: loaded ${loaded.files.join(", ")}\n`);
	}
	if (loaded.unchecked.length > 0) {
		process.stderr.write(
			`emdash-fleet: Git isn't installed, so ${loaded.unchecked.join(", ")} wasn't checked for being tracked\n`,
		);
	}
	return loaded.env;
}

function reportStep(key: string, step: SiteStep): void {
	const detail = step.detail ? `: ${oneLine(step.detail)}` : "";
	process.stderr.write(`emdash-fleet: ${key}: ${step.name} ${step.status}${detail}\n`);
}

function formatTable(rows: string[][]): string {
	const widths = rows[0]!.map((_, column) => Math.max(...rows.map((row) => row[column]!.length)));
	return rows
		.map((row) =>
			row
				.map((cell, column) => cell.padEnd(widths[column]!))
				.join("  ")
				.trimEnd(),
		)
		.join("\n");
}

function formatList(result: CommandResult<ListedSite>, configPath: string): string {
	if (result.sites.length === 0) return `${configPath} lists no sites.`;
	return formatTable([
		["KEY", "URL", "LAYOUT", "GROUPS"],
		...result.sites.map((site) => [
			site.key,
			printable(site.url),
			site.layout,
			printable(site.groups.join(", ")),
		]),
	]);
}

// A site chooses its version and deployment ID, and has a say in why a request
// to it failed, so none of them reaches the terminal unfiltered. Nor does a
// config value, which a config computes or reads from elsewhere.
function printable(value: string | undefined): string {
	return value ? withoutControlCharacters(value) : "-";
}

// A step's detail can carry a tool's output of several lines.
function oneLine(value: string | undefined): string {
	return printable(value?.replace(WHITESPACE_PATTERN, " ").trim());
}

function statusNote(site: StatusSite): string {
	if (site.removed && site.status === "skipped") return "removed, not in service";
	const step = (name: string) => site.steps.find((entry) => entry.name === name);
	const health = step("health");
	const waiting = site.steps.find((entry) => entry.status === "waiting")?.detail;
	return [
		health?.status === "done" ? health.detail : undefined,
		site.error?.message ??
			waiting ??
			(site.updateAvailable ? "update available" : step("latest")?.detail),
	]
		.filter(Boolean)
		.join("; ");
}

function pullRequestCell(site: StatusSite): string {
	if (site.pullRequest) return `open, checks ${site.pullRequest.checks}`;
	const step = site.steps.find((candidate) => candidate.name === "pull-request");
	return step?.status === "done" ? "none" : "-";
}

function pendingMigrations(site: StatusSite): string {
	if (site.pendingMigrations === undefined) return "-";
	return site.pendingMigrations === 0 ? "none" : `${site.pendingMigrations} pending`;
}

function removedOn(site: StatusSite): string {
	if (site.removed === undefined) return "-";
	return site.removed ? printable(site.removedAt?.slice(0, 10)) : "no";
}

function formatStatus(result: StatusResult, configPath: string): string {
	if (result.sites.length === 0) return `${configPath} lists no sites.`;
	const platform = result.provider !== undefined;
	const pullRequests = result.sites.some((site) =>
		site.steps.some((step) => step.name === "pull-request" && step.status !== "skipped"),
	);
	const table = formatTable([
		[
			"KEY",
			"VERSION",
			"LATEST",
			"DEPLOYMENT",
			"REACHABLE",
			"HTTP",
			...(platform ? ["MIGRATIONS", "REMOVED"] : []),
			...(pullRequests ? ["PULL REQUEST"] : []),
			"NOTE",
		],
		...result.sites.map((site) => [
			site.key,
			printable(site.version),
			printable(site.latestVersion),
			printable(
				site.deploymentId && UUID_PATTERN.test(site.deploymentId)
					? site.deploymentId.slice(0, 8)
					: site.deploymentId,
			),
			site.reachable ? "yes" : "no",
			site.httpStatus === undefined ? "-" : String(site.httpStatus),
			...(platform ? [pendingMigrations(site), removedOn(site)] : []),
			...(pullRequests ? [pullRequestCell(site)] : []),
			withoutControlCharacters(statusNote(site)),
		]),
	]);
	const open = result.sites.flatMap((site) =>
		site.pullRequest ? [`  ${site.key}: ${printable(site.pullRequest.url)}`] : [],
	);
	return open.length === 0 ? table : [table, "", "Open update pull requests:", ...open].join("\n");
}

function formatSites(
	result: CommandResult<
		SiteResult & { signInLink?: string; repository?: string; handover?: string[] }
	>,
): string {
	const lines = [
		formatTable([
			["KEY", "STATUS", "NOTE"],
			...result.sites.map((site) => [
				site.key,
				site.status,
				oneLine(
					site.error?.message ??
						site.steps.find((step) => step.status === "waiting")?.detail ??
						site.steps.at(-1)?.detail,
				),
			]),
		]),
	];
	for (const site of result.sites) {
		if (site.signInLink) lines.push("", `Sign-in link for ${site.key}:`, site.signInLink);
		if (site.handover) {
			lines.push(
				"",
				`Later deploys of ${site.key} come from ${printable(site.repository)}, not from this tool. What is left to set up:`,
				...site.handover.map((item) => `  - ${oneLine(item)}`),
			);
		}
	}
	return lines.join("\n");
}

function formatReconcile(result: ReconcileResult): string {
	const lines = [formatSites(result)];
	if (result.unnamed.length > 0) {
		lines.push("", "Resources that no entry names:");
		for (const site of result.unnamed) {
			const notes = [
				site.fleet
					? `fleet ${printable(site.fleet)}`
					: site.markerUnknown
						? `marker not read: ${oneLine(site.markerUnknown)}`
						: "no marker",
				...(site.removedAt ? [`removed ${printable(site.removedAt)}`] : []),
			];
			lines.push(`  ${printable(site.key)} (${notes.join(", ")})`);
		}
	}
	if (result.unnamedIncomplete) {
		lines.push("", `Resources that no entry names: ${printable(result.unnamedIncomplete)}`);
	}
	return lines.join("\n");
}

function formatDeploy(result: DeployResult): string {
	const lines = [formatSites(result)];
	if (result.stoppedAfter !== undefined) {
		const unreached = result.sites.filter(
			(site) => site.layout === "shared" && site.wave === undefined,
		).length;
		lines.push(
			"",
			`No wave started after wave ${result.stoppedAfter}: ${unreached} ${unreached === 1 ? "site wasn't" : "sites weren't"} reached.`,
		);
	}
	return lines.join("\n");
}

function formatUpdate(result: UpdateResult): string {
	const lines = [formatSites(result)];
	const pullRequests = result.sites.flatMap((site) =>
		site.pullRequest && site.pullRequest.state !== "merged"
			? [`  ${site.key}: ${printable(site.pullRequest.url)} (${site.pullRequest.state})`]
			: [],
	);
	if (pullRequests.length > 0) lines.push("", "Update pull requests:", ...pullRequests);
	if (result.stoppedAfter !== undefined) {
		const unreached = result.sites.filter(
			(site) => site.steps[0]?.name === "wave" && site.wave === undefined,
		).length;
		lines.push(
			"",
			`No wave started after wave ${result.stoppedAfter}: ${unreached} ${unreached === 1 ? "site wasn't" : "sites weren't"} reached.`,
		);
	}
	return lines.join("\n");
}

function formatLeftToDo(result: CommandResult<RemovedSite | RestoredSite>): string {
	const lines = [formatSites(result)];
	for (const site of result.sites) {
		if (!site.next) continue;
		lines.push(
			"",
			`Left to do for ${site.key}:`,
			...site.next.map((line) => `  - ${printable(line)}`),
		);
	}
	return lines.join("\n");
}

function reportUnsavedTokens(result: {
	sites: readonly { key: string; tokenUnsaved?: string }[];
}): void {
	for (const site of result.sites) {
		if (site.tokenUnsaved) {
			process.stderr.write(
				`emdash-fleet: couldn't save the renewed token of ${site.key}, so the next run renews it again: ${printable(site.tokenUnsaved)}\n`,
			);
		}
	}
}

async function confirmOnTerminal(question: string): Promise<boolean> {
	const prompt = createInterface({ input: process.stdin, output: process.stderr });
	try {
		const answer = await prompt.question(`${question} [y/N] `);
		return ["y", "yes"].includes(answer.trim().toLowerCase());
	} finally {
		prompt.close();
	}
}

function exitCode(result: CommandResult): number {
	if (result.summary.failed > 0) return EXIT_FAILED;
	return result.summary.waiting > 0 ? EXIT_WAITING : EXIT_DONE;
}

const listCommand = defineCommand({
	meta: { name: "list", description: "List the sites in the fleet config" },
	args: commonArgs,
	async run({ args }) {
		const fleet = await loadFleetConfig({ config: args.config });
		const result = list(fleet);
		const output = args.json ? printableJson(result) : formatList(result, fleet.configPath);
		process.stdout.write(`${output}\n`);
	},
});

const statusCommand = defineCommand({
	meta: {
		name: "status",
		description:
			"Show each site's running version, deployment, newest available version and open update pull request",
	},
	args: { ...commonArgs, ...selectionArgs, ...envArgs },
	async run({ args, data }) {
		const fleet = await loadFleetConfig({ config: args.config });
		const result = await status(fleet, {
			select: { sites: repeated(data, "site"), groups: repeated(data, "group"), all: args.all },
			env: await loadEnv(fleet, data),
		});
		reportUnsavedTokens(result);
		const output = args.json ? printableJson(result) : formatStatus(result, fleet.configPath);
		process.stdout.write(`${output}\n`);
		return exitCode(result);
	},
});

const adoptCommand = defineCommand({
	meta: {
		name: "adopt",
		description: "Check the entry of a site that already exists; changes nothing",
	},
	args: { ...commonArgs, ...envArgs, ...keyArgs },
	async run({ args, data }) {
		const fleet = await loadFleetConfig({ config: args.config });
		const result = await adopt(fleet, siteKey(data), {
			env: await loadEnv(fleet, data),
			onStep: args.json ? undefined : reportStep,
		});
		process.stdout.write(`${args.json ? printableJson(result) : formatSites(result)}\n`);
		return exitCode(result);
	},
});

const provisionCommand = defineCommand({
	meta: {
		name: "provision",
		description: "Create a new site from its entry, or finish a run that stopped",
	},
	args: {
		...commonArgs,
		...envArgs,
		...keyArgs,
		admin: {
			type: "string",
			valueHint: "email",
			description: "Email of the site's first Admin; needed until the site has one",
		},
		title: { type: "string", valueHint: "text", description: "The site's title" },
		tagline: { type: "string", valueHint: "text", description: "The site's tagline" },
		...signInArgs,
		template: {
			type: "string",
			valueHint: "template",
			description:
				"repo layout: the template for an empty repository, such as github:<owner>/<repo>/<directory>#<ref> (default: the entry's template)",
		},
		"accept-repository": {
			type: "boolean",
			description:
				"repo layout: use an existing repository for a new site, after you checked who made it and who can read it",
		},
		"pass-env": {
			type: "string",
			valueHint: "name",
			description:
				"repo layout: pass this environment variable on to the install and the build of the new checkout, such as a private registry's token (repeatable)",
		},
		"dry-run": {
			type: "boolean",
			description: "Show what the command would do, and change nothing",
		},
	},
	async run({ args, data }) {
		const fleet = await loadFleetConfig({ config: args.config });
		const output = args.json ? process.stderr : process.stdout;
		const result = await provision(fleet, siteKey(data), {
			template: args.template,
			acceptRepository: args["accept-repository"],
			passEnv: repeated(data, "pass-env"),
			env: await loadEnv(fleet, data),
			admin: args.admin,
			title: args.title,
			tagline: args.tagline,
			externalAuth: args["external-auth"],
			signInLink: printsSignInLink(args["print-sign-in-link"], process.stdout, process.env),
			linkTtlSeconds: linkTtlSeconds(args["link-ttl"]),
			dryRun: args["dry-run"],
			onStep: reportStep,
			log: (line) => output.write(`${line}\n`),
		});
		process.stdout.write(`${args.json ? printableJson(result) : formatSites(result)}\n`);
		return exitCode(result);
	},
});

const deployCommand = defineCommand({
	meta: {
		name: "deploy",
		description: "Deploy the project's existing build to the selected shared sites, in waves",
	},
	args: {
		...commonArgs,
		...selectionArgs,
		...envArgs,
		...waveArgs,
		"accept-database": {
			type: "string",
			valueHint: "id",
			description:
				"Deploy the site whose database, found by name, has this ID, although the site runs on another one",
		},
		timeout: {
			type: "string",
			valueHint: "duration",
			description:
				"How long a site may take to report the new deployment, such as 90s or 5m (default: 2m)",
		},
		"dry-run": {
			type: "boolean",
			description: "Show the steps and the pending migrations, and change nothing",
		},
	},
	async run({ args, data }) {
		const fleet = await loadFleetConfig({ config: args.config });
		const waveSize = parseWaveSize(args["wave-size"]);
		const timeoutMs = timeoutMilliseconds(args.timeout);
		const order = args.order === undefined ? undefined : await readSiteOrder(fleet, args.order);
		const result = await deploy(fleet, {
			select: { sites: repeated(data, "site"), groups: repeated(data, "group"), all: args.all },
			env: await loadEnv(fleet, data),
			waveSize,
			order,
			acceptDatabase: args["accept-database"],
			timeoutMs,
			dryRun: args["dry-run"],
			onStep: reportStep,
		});
		process.stdout.write(`${args.json ? printableJson(result) : formatDeploy(result)}\n`);
		if (!args["dry-run"] && result.sites.every((site) => site.status === "skipped")) {
			process.stderr.write(
				"emdash-fleet: Nothing was deployed: every selected site was skipped.\n",
			);
			return EXIT_USAGE;
		}
		return exitCode(result);
	},
});

const removeCommand = defineCommand({
	meta: {
		name: "remove",
		description: "Take a site out of service: export it, detach its domain and keep its data",
	},
	args: {
		...commonArgs,
		...envArgs,
		...keyArgs,
		out: {
			type: "string",
			valueHint: "dir",
			description: "The directory the site's export is written into, as <key>.emdash",
		},
		"accept-database": {
			type: "string",
			valueHint: "id",
			description:
				"Remove the site whose database, found by name, has this ID, although the site runs on another one",
		},
	},
	async run({ args, data }) {
		const fleet = await loadFleetConfig({ config: args.config });
		if (args.out === undefined) {
			throw new FleetUsageError(
				"OPTION_INVALID",
				"remove exports the site before it changes anything. Pass --out <dir> for the export.",
			);
		}
		const result = await remove(fleet, siteKey(data), {
			out: args.out,
			acceptDatabase: args["accept-database"],
			env: await loadEnv(fleet, data),
			onStep: reportStep,
		});
		reportUnsavedTokens(result);
		process.stdout.write(`${args.json ? printableJson(result) : formatLeftToDo(result)}\n`);
		return exitCode(result);
	},
});

const reconcileCommand = defineCommand({
	meta: {
		name: "reconcile",
		description:
			"Compare the selected entries with the platform and finish provisioning that stopped",
	},
	args: {
		...commonArgs,
		...selectionArgs,
		...envArgs,
		...signInArgs,
		abandon: {
			type: "string",
			valueHint: "key",
			description: "Delete the resources of a provisioned site nobody has used yet",
		},
		yes: { type: "boolean", description: "With --abandon: delete without asking" },
		restore: {
			type: "boolean",
			description: "With exactly one --site: bring a removed site back into service",
		},
		"accept-database": {
			type: "string",
			valueHint: "id",
			description:
				"With --restore: restore the site whose database, found by name, has this ID, although the site runs on another one",
		},
	},
	async run({ args, data }) {
		const fleet = await loadFleetConfig({ config: args.config });
		const select = {
			sites: repeated(data, "site"),
			groups: repeated(data, "group"),
			all: args.all,
		};
		if (args.restore) {
			if (
				select.sites.length !== 1 ||
				select.groups.length > 0 ||
				select.all ||
				args.abandon !== undefined
			) {
				throw new FleetUsageError(
					"SELECTION_CONFLICT",
					"--restore brings back one site. Pass exactly one --site <key>, and leave out --group, --all and --abandon.",
				);
			}
			const result = await restore(fleet, select.sites[0]!, {
				acceptDatabase: args["accept-database"],
				env: await loadEnv(fleet, data),
				onStep: reportStep,
			});
			process.stdout.write(`${args.json ? printableJson(result) : formatLeftToDo(result)}\n`);
			return exitCode(result);
		}
		if (args.abandon !== undefined) {
			if (select.sites.length > 0 || select.groups.length > 0 || select.all) {
				throw new FleetUsageError(
					"SELECTION_CONFLICT",
					"--abandon names its site itself. Leave out --site, --group and --all.",
				);
			}
			const result = await abandon(fleet, args.abandon, {
				env: await loadEnv(fleet, data),
				onStep: args.json ? undefined : reportStep,
				async confirm(resources, kept) {
					if (args.yes) return true;
					if (!process.stdin.isTTY) {
						throw new FleetUsageError(
							"OPTION_INVALID",
							"--abandon asks before it deletes, and this isn't an interactive terminal. Pass --yes to delete without the question.",
						);
					}
					const lines = (names: string[]) => names.map((name) => `  ${printable(name)}`).join("\n");
					process.stderr.write(`This deletes, for good:\n${lines(resources)}\n`);
					if (kept.length > 0) {
						process.stderr.write(`It keeps the storage that the entry names:\n${lines(kept)}\n`);
					}
					return confirmOnTerminal(`Delete the resources of "${args.abandon}"?`);
				},
			});
			process.stdout.write(`${args.json ? printableJson(result) : formatSites(result)}\n`);
			return exitCode(result);
		}
		if (args.yes) {
			throw new FleetUsageError(
				"OPTION_INVALID",
				"--yes answers the question of --abandon <key>, and reconcile asks none without it. Leave it out, or pass --abandon.",
			);
		}
		const result = await reconcile(fleet, {
			select,
			env: await loadEnv(fleet, data),
			externalAuth: args["external-auth"],
			signInLink: printsSignInLink(args["print-sign-in-link"], process.stdout, process.env),
			linkTtlSeconds: linkTtlSeconds(args["link-ttl"]),
			onStep: reportStep,
		});
		process.stdout.write(`${args.json ? printableJson(result) : formatReconcile(result)}\n`);
		const code = exitCode(result);
		return result.unnamedIncomplete && code !== EXIT_FAILED ? EXIT_FAILED : code;
	},
});

const updateCommand = defineCommand({
	meta: {
		name: "update",
		description:
			"Open an update pull request in the repository of each selected repo site, in waves",
	},
	args: {
		...commonArgs,
		...selectionArgs,
		...envArgs,
		...waveArgs,
		timeout: {
			type: "string",
			valueHint: "duration",
			description:
				"How long a site may take to report the new version, such as 30m or 2h (default: 1h)",
		},
		wait: {
			type: "boolean",
			default: true,
			description: "Wait until each site reports the new version",
			negativeDescription:
				"Open the pull requests, read each site once, and exit with 0 unless a site failed",
		},
		release: {
			type: "string",
			valueHint: "version",
			description: "Update to this emdash version only, and fail a site whose plan names another",
		},
		to: {
			type: "string",
			valueHint: "tag",
			description: "The dist-tag to update to (default: latest)",
		},
		reopen: {
			type: "boolean",
			description: "Open a new pull request for a version whose pull request was closed unmerged",
		},
		"pass-env": {
			type: "string",
			valueHint: "name",
			description:
				"Pass this environment variable on to installs and upgrade-emdash, such as a private registry's token; its value is one line (repeatable)",
		},
	},
	async run({ args, data }) {
		const fleet = await loadFleetConfig({ config: args.config });
		const waveSize = parseWaveSize(args["wave-size"]);
		const timeoutMs = timeoutMilliseconds(args.timeout);
		const order = args.order === undefined ? undefined : await readSiteOrder(fleet, args.order);
		const result = await update(fleet, {
			select: { sites: repeated(data, "site"), groups: repeated(data, "group"), all: args.all },
			env: await loadEnv(fleet, data),
			waveSize,
			order,
			timeoutMs,
			noWait: !args.wait,
			release: args.release,
			to: args.to,
			reopen: args.reopen,
			passEnv: repeated(data, "pass-env"),
			onStep: reportStep,
		});
		process.stdout.write(`${args.json ? printableJson(result) : formatUpdate(result)}\n`);
		const code = updateExitCode(result, { noWait: !args.wait });
		if (code === EXIT_USAGE) {
			process.stderr.write("emdash-fleet: Nothing was updated: every selected site was skipped.\n");
		}
		return code;
	},
});

const subCommands: Record<string, CommandDef> = {
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- citty types each command by its own args; this map only finds a command by name
	list: listCommand as CommandDef,
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- citty types each command by its own args; this map only finds a command by name
	status: statusCommand as CommandDef,
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- citty types each command by its own args; this map only finds a command by name
	adopt: adoptCommand as CommandDef,
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- citty types each command by its own args; this map only finds a command by name
	provision: provisionCommand as CommandDef,
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- citty types each command by its own args; this map only finds a command by name
	deploy: deployCommand as CommandDef,
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- citty types each command by its own args; this map only finds a command by name
	update: updateCommand as CommandDef,
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- citty types each command by its own args; this map only finds a command by name
	remove: removeCommand as CommandDef,
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- citty types each command by its own args; this map only finds a command by name
	reconcile: reconcileCommand as CommandDef,
};

const main = defineCommand({
	meta: { name: "emdash-fleet", description: "Run many EmDash sites from one site list" },
	subCommands,
});

// citty ignores options a command doesn't declare, so a mistyped one would run
// the command without it, and it keeps only the last value of a repeated option.
// It also reads `--no-dry-run --dry-run` as no dry run, whatever the order.
async function parseOptions(
	command: CommandDef,
	rawArgs: string[],
): Promise<ParsedArgs | { problem: string }> {
	const args = (await (typeof command.args === "function" ? command.args() : command.args)) ?? {};
	const options: Record<string, { type: "string" | "boolean"; multiple?: boolean }> = {};
	const positional: string[] = [];
	for (const [name, arg] of Object.entries(args)) {
		if (arg.type === "positional") {
			positional.push(name);
			continue;
		}
		options[name] =
			arg.type === "boolean"
				? { type: "boolean" }
				: { type: "string", multiple: REPEATABLE_OPTIONS.has(name) };
	}
	try {
		const { values, positionals, tokens } = parseArgs({
			args: rawArgs,
			options,
			allowNegative: true,
			allowPositionals: positional.length > 0,
			tokens: true,
		});
		const given = new Map<string, string>();
		for (const token of tokens) {
			if (token.kind !== "option" || options[token.name]?.type !== "boolean") continue;
			const earlier = given.get(token.name) ?? token.rawName;
			if (earlier !== token.rawName) {
				return { problem: `Options '${earlier}' and '${token.rawName}' can't be combined` };
			}
			given.set(token.name, token.rawName);
		}
		const empty = Object.keys(values).find((name) => [values[name]].flat().includes(""));
		if (empty !== undefined) return { problem: `Option '--${empty}' needs a value` };
		if (positionals.length < positional.length) {
			return { problem: `Missing the site's ${positional[positionals.length]}` };
		}
		if (positionals.length > positional.length) {
			return { problem: `Unexpected argument '${positionals[positional.length]}'` };
		}
		return { values, positionals };
	} catch (error) {
		if (
			error instanceof TypeError &&
			"code" in error &&
			String(error.code).startsWith("ERR_PARSE_ARGS_")
		) {
			return { problem: error.message };
		}
		throw error;
	}
}

/** Prints to stderr what a library or core's seed says, which can quote the project's files. */
function printMessage(...values: unknown[]): void {
	const lines = format(...values).split("\n");
	process.stderr.write(`${lines.map(withoutControlCharacters).join("\n")}\n`);
}

async function run(rawArgs: string[]): Promise<number> {
	const name = rawArgs[0];
	const subCommand = name && Object.hasOwn(subCommands, name) ? subCommands[name] : undefined;
	if (rawArgs.includes("--help") || rawArgs.includes("-h")) {
		await (subCommand ? showUsage(subCommand, main) : showUsage(main));
		return EXIT_DONE;
	}
	if (!subCommand) {
		process.stderr.write(`${await renderUsage(main)}\n\n`);
		if (name !== undefined) {
			const kind = name.startsWith("-") ? "option" : "command";
			process.stderr.write(`emdash-fleet: Unknown ${kind} '${name}'\n`);
		}
		return EXIT_USAGE;
	}
	const parsed = await parseOptions(subCommand, rawArgs.slice(1));
	if ("problem" in parsed) {
		process.stderr.write(`${await renderUsage(subCommand, main)}\n\n`);
		process.stderr.write(`emdash-fleet: ${parsed.problem}\n`);
		return EXIT_USAGE;
	}

	// Core's seed reports its progress with console.log, and libraries print with
	// console.info, console.debug and console.dir; stdout carries only the
	// command's result. Node's console.dir writes to stdout without console.log.
	console.log = printMessage;
	console.info = printMessage;
	console.debug = printMessage;
	console.warn = printMessage;
	console.error = printMessage;
	console.dir = (item, options) => printMessage(inspect(item, options));

	try {
		const { result } = await runCommand(subCommand, {
			rawArgs: rawArgs.slice(1),
			data: parsed,
		});
		return typeof result === "number" ? result : EXIT_DONE;
	} catch (error) {
		// A message can quote what a site's database or the platform holds.
		if (error instanceof FleetConfigError || error instanceof FleetUsageError) {
			process.stderr.write(`emdash-fleet: ${withoutControlCharacters(error.message)}\n`);
			return EXIT_USAGE;
		}
		if (error instanceof FleetProviderError || error instanceof RepositoryHostError) {
			process.stderr.write(`emdash-fleet: ${withoutControlCharacters(error.message)}\n`);
			return EXIT_FAILED;
		}
		printMessage(error);
		return EXIT_FAILED;
	}
}

process.exitCode = await run(process.argv.slice(2));
