import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join, relative } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { findOnPath } from "../src/executable.js";

const TOOL = process.platform === "win32" ? "tool.exe" : "tool";

let dir: string;
let bin: string;

beforeEach(async () => {
	dir = await realpath(await mkdtemp(join(tmpdir(), "emdash-fleet-path-")));
	bin = join(dir, "bin");
	await mkdir(bin);
	await writeFile(join(bin, TOOL), "#!/bin/sh\n", { mode: 0o755 });
});

afterEach(async () => {
	await rm(dir, { recursive: true, force: true });
});

describe("findOnPath", () => {
	it("finds a program in the first PATH directory that has it", async () => {
		const path = [join(dir, "missing"), bin, "/usr/bin"].join(delimiter);

		expect(await findOnPath("tool", { PATH: path })).toBe(join(bin, TOOL));
	});

	it("doesn't take a program from a relative or an empty PATH entry", async () => {
		const path = ["", ".", relative(process.cwd(), bin)].join(delimiter);

		expect(await findOnPath("tool", { PATH: path })).toBeUndefined();
	});

	it.skipIf(process.platform === "win32")("passes over a file that can't be run", async () => {
		await writeFile(join(dir, "tool"), "notes\n", { mode: 0o644 });

		expect(await findOnPath("tool", { PATH: [dir, bin].join(delimiter) })).toBe(join(bin, "tool"));
	});
});
