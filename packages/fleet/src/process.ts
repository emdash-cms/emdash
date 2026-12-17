import { spawn } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { delimiter, isAbsolute, join } from "node:path";

const MAX_OUTPUT_BYTES = 16 * 1024 * 1024;
const KILL_GRACE_MS = 5000;
// How long output is read after the command itself has ended.
const DRAIN_GRACE_MS = 2000;
const GROUPS = process.platform !== "win32";
const PASSED_SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
const WINDOWS_SHIMS = new Set(["npm", "npx", "pnpm", "yarn"]);
// What Windows tries for a command name that has no ending.
const WINDOWS_ENDINGS = [".com", ".exe"];
const SHELL_SAFE_PATTERN = /^[A-Za-z0-9@._=:/-]+$/;
const TAIL_LINES = 8;
const TAIL_LINE_LENGTH = 500;
// oxlint-disable-next-line no-control-regex -- terminal escape sequences start with the ESC control character
const ANSI_PATTERN = /\u001B\[[0-9;?]*[ -/]*[@-~]/g;

export interface ProcessOutput {
	/** `null` when a signal ended the process. */
	code: number | null;
	stdout: string;
	stderr: string;
	timedOut: boolean;
	/** The output was longer than is kept, and its start is missing. */
	truncated: boolean;
}

export interface RunProcessOptions {
	cwd: string;
	/** The whole environment of the process. Nothing is added to it. */
	env: Record<string, string>;
	/** Written to the process's standard input, which is closed otherwise. */
	input?: string;
	timeoutMs?: number;
}

/** The process couldn't be started, as when its command isn't installed. */
export class ProcessStartError extends Error {
	override readonly name = "ProcessStartError";

	constructor(
		readonly command: string,
		readonly missing: boolean,
		options: { cause: unknown },
	) {
		super(
			missing
				? `\`${command}\` isn't installed, or isn't on the PATH.`
				: `Couldn't start \`${command}\`.`,
			options,
		);
	}
}

/** The entries of a `PATH` value that name the same directory from every working directory. */
export function absolutePath(value: string): string {
	return value
		.split(delimiter)
		.filter((entry) => isAbsolute(entry))
		.join(delimiter);
}

function isProgram(file: string): boolean {
	try {
		if (!statSync(file).isFile()) return false;
		accessSync(file, constants.X_OK);
		return true;
	} catch {
		return false;
	}
}

/**
 * The file a command name stands for, from the absolute entries of `PATH`.
 * A process started by the bare name could be another file: Windows looks in
 * the working directory first, and a relative `PATH` entry is read from the
 * working directory on every system.
 */
export function findProgram(command: string, env: Record<string, string | undefined>): string {
	const windows = process.platform === "win32";
	const path = windows
		? Object.entries(env).find(([name]) => name.toUpperCase() === "PATH")?.[1]
		: env.PATH;
	const names = windows ? WINDOWS_ENDINGS.map((ending) => `${command}${ending}`) : [command];
	for (const directory of absolutePath(path ?? "").split(delimiter)) {
		if (directory === "") continue;
		for (const name of names) {
			const file = join(directory, name);
			if (isProgram(file)) return file;
		}
	}
	throw new ProcessStartError(command, true, { cause: undefined });
}

class Collector {
	private chunks: Buffer[] = [];
	private bytes = 0;
	truncated = false;

	add(chunk: Buffer): void {
		this.chunks.push(chunk);
		this.bytes += chunk.byteLength;
		// Keeps the end of the output, which is where a tool reports why it failed.
		while (this.bytes > MAX_OUTPUT_BYTES && this.chunks.length > 1) {
			this.bytes -= this.chunks.shift()!.byteLength;
			this.truncated = true;
		}
	}

	text(): string {
		return Buffer.concat(this.chunks).toString("utf8");
	}
}

// Each process leads a process group of its own, so the terminal's interrupt doesn't reach it.
const running = new Set<number>();

function signalGroup(pid: number, signal: NodeJS.Signals): void {
	try {
		process.kill(GROUPS ? -pid : pid, signal);
	} catch {
		// The group has ended already.
	}
}

function stopRunning(): void {
	for (const pid of running) signalGroup(pid, "SIGKILL");
}

// What is left to do when a signal or `process.exit()` ends the tool: no `finally` runs then.
const endings = new Set<() => void>();

function end(): void {
	stopRunning();
	for (const ending of endings) {
		try {
			ending();
		} catch {
			// The tool ends either way.
		}
	}
	running.clear();
	endings.clear();
}

function passOn(signal: NodeJS.Signals): void {
	end();
	listen();
	process.kill(process.pid, signal);
}

function listen(): void {
	process.removeListener("exit", end);
	for (const signal of PASSED_SIGNALS) process.removeListener(signal, passOn);
	if (running.size === 0 && endings.size === 0) return;
	process.once("exit", end);
	for (const signal of PASSED_SIGNALS) process.once(signal, passOn);
}

function track(pid: number): void {
	running.add(pid);
	listen();
}

function untrack(pid: number): void {
	running.delete(pid);
	listen();
}

/**
 * Has `ending` called when a signal or `process.exit()` ends the tool, after
 * the processes it started are stopped. It has to finish without waiting for
 * anything. Returns the call that takes it back.
 */
export function atEnd(ending: () => void): () => void {
	endings.add(ending);
	listen();
	return () => {
		endings.delete(ending);
		listen();
	};
}

/**
 * Runs a command and collects its output. Resolves for every exit code;
 * rejects only when the process can't be started. When the command ends or
 * runs out of time, every process it left in its group is stopped, and output
 * that such a process still holds open isn't waited for.
 */
export function runProcess(
	command: string,
	args: readonly string[],
	options: RunProcessOptions,
): Promise<ProcessOutput> {
	return new Promise((resolveOutput, reject) => {
		// The package managers are .cmd shims on Windows, which Node.js only runs through a shell.
		const viaShell = process.platform === "win32" && WINDOWS_SHIMS.has(command);
		if (viaShell && !args.every((arg) => SHELL_SAFE_PATTERN.test(arg))) {
			reject(new Error(`Won't pass ${command}'s arguments through a shell.`));
			return;
		}
		const child = viaShell
			? spawn([command, ...args].join(" "), {
					cwd: options.cwd,
					env: options.env,
					shell: true,
					stdio: ["pipe", "pipe", "pipe"],
				})
			: spawn(command, args, {
					cwd: options.cwd,
					env: options.env,
					detached: GROUPS,
					stdio: ["pipe", "pipe", "pipe"],
				});
		const pid = child.pid;
		if (pid !== undefined) track(pid);

		const stdout = new Collector();
		const stderr = new Collector();
		child.stdout.on("data", (chunk: Buffer) => stdout.add(chunk));
		child.stderr.on("data", (chunk: Buffer) => stderr.add(chunk));
		child.stdin.on("error", () => {});
		child.stdin.end(options.input ?? "");

		let timedOut = false;
		let killTimer: NodeJS.Timeout | undefined;
		let drainTimer: NodeJS.Timeout | undefined;
		const stop = (signal: NodeJS.Signals) => {
			if (pid !== undefined) signalGroup(pid, signal);
		};
		const timer =
			options.timeoutMs === undefined
				? undefined
				: setTimeout(() => {
						timedOut = true;
						stop("SIGTERM");
						killTimer = setTimeout(stop, KILL_GRACE_MS, "SIGKILL");
						killTimer.unref();
					}, options.timeoutMs);

		let settled = false;
		const finish = (code: number | null) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			clearTimeout(killTimer);
			clearTimeout(drainTimer);
			if (pid !== undefined) untrack(pid);
			resolveOutput({
				code,
				stdout: stdout.text(),
				stderr: stderr.text(),
				timedOut,
				truncated: stdout.truncated || stderr.truncated,
			});
		};

		child.once("error", (error) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			clearTimeout(killTimer);
			if (pid !== undefined) untrack(pid);
			const missing = "code" in error && error.code === "ENOENT";
			reject(new ProcessStartError(command, missing, { cause: error }));
		});
		child.once("exit", (code) => {
			stop("SIGKILL");
			drainTimer = setTimeout(() => {
				child.stdout.destroy();
				child.stderr.destroy();
				finish(code);
			}, DRAIN_GRACE_MS);
		});
		child.once("close", (code) => finish(code));
	});
}

/**
 * The last lines of a tool's output, without terminal colours, for an error
 * message. A longer line keeps its start.
 */
export function outputTail(output: ProcessOutput): string {
	const text = (output.stderr.trim() || output.stdout.trim()).replace(ANSI_PATTERN, "");
	return text
		.split("\n")
		.map((line) => line.trimEnd())
		.filter((line) => line !== "")
		.slice(-TAIL_LINES)
		.map((line) =>
			line.length > TAIL_LINE_LENGTH ? `${line.slice(0, TAIL_LINE_LENGTH)}...` : line,
		)
		.join("\n");
}
