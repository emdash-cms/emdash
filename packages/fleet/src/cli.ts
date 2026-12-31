#!/usr/bin/env node
import { parseArgs } from "node:util";

import { defineCommand, renderUsage, runCommand, showUsage, type CommandDef } from "citty";

import { CONFIG_FILE_NAME, FleetConfigError, loadFleetConfig } from "./config.js";
import { loadFleetEnv } from "./env.js";
import { FleetUsageError } from "./errors.js";
import { list, type ListedSite } from "./list.js";
import type { CommandResult } from "./result.js";
import { status, type StatusSite } from "./status.js";
import { printableJson, withoutControlCharacters } from "./terminal.js";

const EXIT_DONE = 0;
const EXIT_FAILED = 1;
const EXIT_USAGE = 2;
const EXIT_WAITING = 3;

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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

const REPEATABLE_OPTIONS = new Set(["site", "group", "env-file"]);

type OptionValues = Record<string, string | boolean | (string | boolean)[] | undefined>;

function repeated(values: unknown, name: string): string[] {
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- run() passes the parsed options as the command's data
	const value = (values as OptionValues | undefined)?.[name];
	return Array.isArray(value) ? value.filter((item) => typeof item === "string") : [];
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

function statusNote(site: StatusSite): string {
	const step = (name: string) => site.steps.find((entry) => entry.name === name);
	const health = step("health");
	return [
		health?.status === "done" ? health.detail : undefined,
		site.error?.message ?? (site.updateAvailable ? "update available" : step("latest")?.detail),
	]
		.filter(Boolean)
		.join("; ");
}

function formatStatus(result: CommandResult<StatusSite>, configPath: string): string {
	if (result.sites.length === 0) return `${configPath} lists no sites.`;
	return formatTable([
		["KEY", "VERSION", "LATEST", "DEPLOYMENT", "REACHABLE", "HTTP", "NOTE"],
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
			withoutControlCharacters(statusNote(site)),
		]),
	]);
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
		description: "Show each site's running version, deployment and newest available version",
	},
	args: { ...commonArgs, ...selectionArgs, ...envArgs },
	async run({ args, data }) {
		const fleet = await loadFleetConfig({ config: args.config });
		const loaded = await loadFleetEnv(fleet, { envFiles: repeated(data, "env-file") });
		if (loaded.files.length > 0) {
			process.stderr.write(`emdash-fleet: loaded ${loaded.files.join(", ")}\n`);
		}
		if (loaded.unchecked.length > 0) {
			process.stderr.write(
				`emdash-fleet: Git isn't installed, so ${loaded.unchecked.join(", ")} wasn't checked for being tracked\n`,
			);
		}
		const result = await status(fleet, {
			select: { sites: repeated(data, "site"), groups: repeated(data, "group"), all: args.all },
			env: loaded.env,
		});
		for (const site of result.sites) {
			if (site.tokenUnsaved) {
				process.stderr.write(
					`emdash-fleet: couldn't save the renewed token of ${site.key}, so the next run renews it again: ${site.tokenUnsaved}\n`,
				);
			}
		}
		const output = args.json ? printableJson(result) : formatStatus(result, fleet.configPath);
		process.stdout.write(`${output}\n`);
		return exitCode(result);
	},
});

const subCommands: Record<string, CommandDef> = {
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- citty types each command by its own args; this map only finds a command by name
	list: listCommand as CommandDef,
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- citty types each command by its own args; this map only finds a command by name
	status: statusCommand as CommandDef,
};

const main = defineCommand({
	meta: { name: "emdash-fleet", description: "Run many EmDash sites from one site list" },
	subCommands,
});

// citty ignores options a command doesn't declare, so a mistyped one would run
// the command without it, and it keeps only the last value of a repeated option.
async function parseOptions(
	command: CommandDef,
	rawArgs: string[],
): Promise<{ values: OptionValues } | { problem: string }> {
	const args = (await (typeof command.args === "function" ? command.args() : command.args)) ?? {};
	const options: Record<string, { type: "string" | "boolean"; multiple?: boolean }> = {};
	for (const [name, arg] of Object.entries(args)) {
		options[name] =
			arg.type === "boolean"
				? { type: "boolean" }
				: { type: "string", multiple: REPEATABLE_OPTIONS.has(name) };
	}
	try {
		const { values } = parseArgs({ args: rawArgs, options, allowNegative: true });
		const empty = Object.keys(values).find((name) => [values[name]].flat().includes(""));
		return empty === undefined ? { values } : { problem: `Option '--${empty}' needs a value` };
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

	try {
		const { result } = await runCommand(subCommand, {
			rawArgs: rawArgs.slice(1),
			data: parsed.values,
		});
		return typeof result === "number" ? result : EXIT_DONE;
	} catch (error) {
		if (error instanceof FleetConfigError || error instanceof FleetUsageError) {
			process.stderr.write(`emdash-fleet: ${withoutControlCharacters(error.message)}\n`);
			return EXIT_USAGE;
		}
		throw error;
	}
}

process.exitCode = await run(process.argv.slice(2));
