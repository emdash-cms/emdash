import { spawn } from "node:child_process";
import { delimiter, isAbsolute } from "node:path";

import { onStopSignal } from "./stop-signals.js";

const MAX_OUTPUT_BYTES = 16 * 1024 * 1024;
const KILL_GRACE_MS = 5000;
// How long output is read after the command itself has ended.
const DRAIN_GRACE_MS = 2000;
const GROUPS = process.platform !== "win32";
const WINDOWS_SHIMS = new Set(["npm", "npx", "pnpm", "yarn"]);
const SHELL_SAFE_PATTERN = /^[A-Za-z0-9@._=:/-]+$/;
const TAIL_LINES = 8;
const LINE_LENGTH = 500;
/** How much of a cut line comes from its end, where a message says what to do. */
const LINE_END_LENGTH = 200;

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
	// The newest first, as a later step can build on an earlier one.
	for (const ending of [...endings].toReversed()) {
		try {
			ending();
		} catch {
			// The tool ends either way.
		}
	}
	running.clear();
	endings.clear();
}

let unregister: (() => void) | undefined;

function endOnSignal(): void {
	end();
	listen();
}

function listen(): void {
	const needed = running.size > 0 || endings.size > 0;
	if (needed === (unregister !== undefined)) return;
	if (needed) {
		process.once("exit", end);
		unregister = onStopSignal(endOnSignal);
	} else {
		process.removeListener("exit", end);
		unregister?.();
		unregister = undefined;
	}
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
 * The last lines of a tool's output, for an error message. `redact` gets all
 * of the output before a line is dropped: a tool can wrap a secret onto the
 * next line, and no redactor knows the half that a cut between the two leaves.
 * For the same reason the first line of truncated output goes: it starts
 * wherever the limit fell. A line keeps its whole length: `shortLines` cuts it
 * afterwards.
 */
export function outputTail(output: ProcessOutput, redact: (text: string) => string): string {
	const text = redact(output.stderr.trim() || output.stdout.trim());
	return text
		.split("\n")
		.slice(output.truncated ? 1 : 0)
		.map((line) => line.trimEnd())
		.filter((line) => line !== "")
		.slice(-TAIL_LINES)
		.join("\n");
}

/**
 * Cuts the middle out of each line that is longer than a message can carry. It
 * takes text that is redacted already: a cut through a secret leaves a part of
 * it that no redactor knows.
 */
export function shortLines(text: string): string {
	return text
		.split("\n")
		.map((line) =>
			line.length > LINE_LENGTH
				? `${line.slice(0, LINE_LENGTH - LINE_END_LENGTH)}...${line.slice(-LINE_END_LENGTH)}`
				: line,
		)
		.join("\n");
}
