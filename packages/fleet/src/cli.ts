#!/usr/bin/env node
import { parseArgs } from "node:util";

import { defineCommand, renderUsage, runCommand, showUsage, type CommandDef } from "citty";

import { CONFIG_FILE_NAME, FleetConfigError, loadFleetConfig } from "./config.js";
import { list, type ListedSite } from "./list.js";
import type { CommandResult } from "./result.js";
import { printableJson, withoutControlCharacters } from "./terminal.js";

const EXIT_DONE = 0;
const EXIT_USAGE = 2;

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

// A config computes its values or reads them from elsewhere, so they can hold
// characters that act on a terminal.
function formatList(result: CommandResult<ListedSite>, configPath: string): string {
	if (result.sites.length === 0) return `${configPath} lists no sites.`;
	const rows = [
		["KEY", "URL", "LAYOUT", "GROUPS"],
		...result.sites.map((site) => [
			site.key,
			withoutControlCharacters(site.url),
			site.layout,
			withoutControlCharacters(site.groups.join(", ")) || "-",
		]),
	];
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

const subCommands: Record<string, CommandDef> = {
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- citty types each command by its own args; this map only finds a command by name
	list: listCommand as CommandDef,
};

const main = defineCommand({
	meta: { name: "emdash-fleet", description: "Run many EmDash sites from one site list" },
	subCommands,
});

// citty ignores options a command doesn't declare, so a mistyped one would run
// the command without it.
async function argumentProblem(
	command: CommandDef,
	rawArgs: string[],
): Promise<string | undefined> {
	const args = (await (typeof command.args === "function" ? command.args() : command.args)) ?? {};
	const options: Record<string, { type: "string" | "boolean" }> = {};
	for (const [name, arg] of Object.entries(args)) {
		options[name] = { type: arg.type === "boolean" ? "boolean" : "string" };
	}
	try {
		const { values } = parseArgs({ args: rawArgs, options, allowNegative: true });
		const empty = Object.keys(values).find((name) => values[name] === "");
		return empty === undefined ? undefined : `Option '--${empty}' needs a value`;
	} catch (error) {
		if (
			error instanceof TypeError &&
			"code" in error &&
			String(error.code).startsWith("ERR_PARSE_ARGS_")
		) {
			return error.message;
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
	const problem = await argumentProblem(subCommand, rawArgs.slice(1));
	if (problem) {
		process.stderr.write(`${await renderUsage(subCommand, main)}\n\n`);
		process.stderr.write(`emdash-fleet: ${problem}\n`);
		return EXIT_USAGE;
	}

	try {
		await runCommand(main, { rawArgs });
		return EXIT_DONE;
	} catch (error) {
		if (error instanceof FleetConfigError) {
			process.stderr.write(`emdash-fleet: ${withoutControlCharacters(error.message)}\n`);
			return EXIT_USAGE;
		}
		throw error;
	}
}

process.exitCode = await run(process.argv.slice(2));
