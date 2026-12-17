import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join, relative } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { findProgram, outputTail, ProcessStartError, runProcess } from "../src/process.js";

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

describe("findProgram", () => {
	it.skipIf(process.platform === "win32")(
		"finds a command through the absolute entries of PATH alone",
		async () => {
			const file = join(dir, "tool");
			await writeFile(file, "#!/bin/sh\n", { mode: 0o755 });
			await writeFile(join(dir, "notes"), "not a program\n");

			expect(findProgram("tool", { PATH: `/nowhere${delimiter}${dir}` })).toBe(file);
			for (const [command, path] of [
				["tool", relative(process.cwd(), dir)],
				["tool", ""],
				["notes", dir],
			] as const) {
				expect(() => findProgram(command, { PATH: path })).toThrow(ProcessStartError);
			}
		},
	);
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
