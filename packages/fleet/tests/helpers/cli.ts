import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";

export const CLI = fileURLToPath(new URL("../../dist/cli.mjs", import.meta.url));

// Node.js before 22.18 runs TypeScript only behind this flag.
export const STRIP_TYPES = process.features.typescript ? [] : ["--experimental-strip-types"];

/** Node.js flags that make the CLI take its stdin for a terminal. */
export const STDIN_TERMINAL = ["--import", "data:text/javascript,process.stdin.isTTY=true"];

/**
 * Runs the built `emdash-fleet`, with neither stdin nor stdout a terminal.
 * `input`, when given, is all the CLI reads from stdin.
 */
export function runCli(
	args: string[],
	cwd: string,
	nodeFlags: string[] = STRIP_TYPES,
	env: Record<string, string> = {},
	input?: string,
) {
	return new Promise<{ code: number; stdout: string; stderr: string }>((resolve) => {
		const child = execFile(
			process.execPath,
			["--no-warnings", ...nodeFlags, CLI, ...args],
			{ cwd, env: { ...process.env, NO_COLOR: "1", ...env } },
			(error, stdout, stderr) => {
				resolve({ code: typeof error?.code === "number" ? error.code : 0, stdout, stderr });
			},
		);
		if (input !== undefined) child.stdin?.end(input);
	});
}
