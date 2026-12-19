import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { atEnd, outputTail, ProcessStartError, runProcess } from "../src/process.js";
import { onStopSignal } from "../src/stop-signals.js";

const NODE = process.execPath;
const env = { PATH: process.env.PATH ?? "" };

let dir: string;

beforeEach(async () => {
	dir = await mkdtemp(join(tmpdir(), "emdash-fleet-process-"));
});

afterEach(async () => {
	await rm(dir, { recursive: true, force: true });
});

const script = (source: string, timeoutMs?: number, input?: string) =>
	runProcess(NODE, ["-e", source], { cwd: dir, env, timeoutMs, input });

describe("runProcess", () => {
	it("returns the exit code and both outputs, and gives the process only the environment it is handed", async () => {
		const output = await runProcess(
			NODE,
			[
				"-e",
				`console.log(JSON.stringify(process.env)); console.error("to stderr"); process.exit(3)`,
			],
			{ cwd: dir, env: { ONLY: "this" } },
		);

		expect(output).toMatchObject({
			code: 3,
			stderr: "to stderr\n",
			timedOut: false,
			truncated: false,
		});
		expect(Object.keys(JSON.parse(output.stdout)).filter((name) => !name.startsWith("__"))).toEqual(
			["ONLY"],
		);
	});

	it("passes arguments on as they are, without a shell", async () => {
		const marker = join(dir, "ran");
		const hostile = `main; touch ${marker} & echo $(touch ${marker})`;

		const output = await runProcess(NODE, ["-e", "console.log(process.argv[1])", hostile], {
			cwd: dir,
			env,
		});

		expect(output.stdout).toBe(`${hostile}\n`);
		await expect(readFile(marker)).rejects.toThrow();
	});

	it("writes the input to the process", async () => {
		const output = await script(`process.stdin.pipe(process.stdout)`, undefined, "one\0two");

		expect(output.stdout).toBe("one\0two");
	});

	it("rejects when the command isn't installed", async () => {
		const error = await runProcess("emdash-fleet-no-such-command", [], { cwd: dir, env }).catch(
			(thrown: unknown) => thrown,
		);

		expect(error).toBeInstanceOf(ProcessStartError);
		expect((error as ProcessStartError).missing).toBe(true);
	});

	it("stops a process that runs out of time", async () => {
		const started = Date.now();

		const output = await script(`setInterval(() => {}, 1000)`, 300);

		expect(output.timedOut).toBe(true);
		expect(output.code).toBeNull();
		expect(Date.now() - started).toBeLessThan(4000);
	});

	it.skipIf(process.platform === "win32")(
		"doesn't wait for a process the command left behind, and stops it",
		async () => {
			const pidFile = join(dir, "left-behind.pid");
			const started = Date.now();

			const output = await runProcess("sh", ["-c", `sleep 30 & echo $! > ${pidFile}; echo done`], {
				cwd: dir,
				env,
				timeoutMs: 20_000,
			});

			expect(output).toMatchObject({ code: 0, stdout: "done\n", timedOut: false });
			expect(Date.now() - started).toBeLessThan(8000);
			const pid = Number((await readFile(pidFile, "utf8")).trim());
			await new Promise((resolve) => setTimeout(resolve, 200));
			expect(() => process.kill(pid, 0)).toThrow();
		},
	);

	it("says when it kept only the end of a long output", async () => {
		const output = await script(
			`const chunk = "x".repeat(1024 * 1024); for (let i = 0; i < 20; i++) process.stdout.write(chunk); process.stdout.write("the end")`,
		);

		expect(output.truncated).toBe(true);
		expect(output.stdout.endsWith("the end")).toBe(true);
		expect(output.stdout.length).toBeLessThan(20 * 1024 * 1024);
	});
});

describe("a signal that ends the tool", () => {
	const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
	let listeners: number[];

	beforeEach(() => {
		listeners = SIGNALS.map((name) => process.listenerCount(name));
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	function listening(): number[] {
		return SIGNALS.map((name, index) => process.listenerCount(name) - listeners[index]!);
	}

	it("is heard through the one listener that the tool's other processes share", async () => {
		const unregister = onStopSignal(() => {});
		const takeBack = atEnd(() => {});
		const running = script("setTimeout(() => {}, 200)");
		try {
			expect(listening()).toEqual([1, 1, 1]);
		} finally {
			await running;
			takeBack();
			unregister();
		}

		expect(listening()).toEqual([0, 0, 0]);
	});

	it("stops a running process, calls what was left to do, and is passed on once", async () => {
		const kill = process.kill.bind(process);
		const passedOn: unknown[][] = [];
		vi.spyOn(process, "kill").mockImplementation((pid, signal) => {
			if (pid !== process.pid) return kill(pid, signal);
			passedOn.push([pid, signal]);
			return true;
		});
		const ending = vi.fn();
		atEnd(ending);
		const running = script("setTimeout(() => {}, 30_000)");

		process.emit("SIGTERM", "SIGTERM");

		expect((await running).code).toBeNull();
		expect(ending).toHaveBeenCalledOnce();
		expect(passedOn).toEqual([[process.pid, "SIGTERM"]]);
		expect(listening()).toEqual([0, 0, 0]);
	});

	it("is heard again for what is left to do after an earlier signal", () => {
		vi.spyOn(process, "kill").mockImplementation(() => true);
		const before = vi.fn();
		const after = vi.fn();
		atEnd(before);
		process.emit("SIGINT", "SIGINT");

		atEnd(after);
		expect(listening()).toEqual([1, 1, 1]);
		process.emit("SIGINT", "SIGINT");

		expect(before).toHaveBeenCalledOnce();
		expect(after).toHaveBeenCalledOnce();
		expect(listening()).toEqual([0, 0, 0]);
	});
});

describe("outputTail", () => {
	it("keeps the last lines of the error output, without colours", () => {
		const stderr = `${Array.from({ length: 12 }, (_, line) => `line ${line + 1}`).join("\n")}\n\u001B[31mfailed\u001B[39m\n`;

		const tail = outputTail({
			code: 1,
			stdout: "ignored",
			stderr,
			timedOut: false,
			truncated: false,
		});

		expect(tail.split("\n")).toHaveLength(8);
		expect(tail.endsWith("line 12\nfailed")).toBe(true);
	});

	it("cuts a line that is longer than a message can carry", () => {
		const tail = outputTail({
			code: 1,
			stdout: "",
			stderr: `Error: the build failed\n${"x".repeat(100_000)}\n`,
			timedOut: false,
			truncated: false,
		});

		expect(tail.startsWith("Error: the build failed\nxxx")).toBe(true);
		expect(tail.length).toBeLessThan(1000);
		expect(tail.endsWith("...")).toBe(true);
	});
});
