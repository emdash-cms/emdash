import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { runCommand } from "citty";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { exportSeedCommand } from "../../../src/cli/commands/export-seed.js";
import { createDatabase } from "../../../src/database/connection.js";
import { runMigrations } from "../../../src/database/migrations/runner.js";

describe("export-seed local database selection", () => {
	let root: string;
	let project: string;
	let fixture: string;
	let d1Directory: string;

	beforeAll(async () => {
		root = await mkdtemp(join(tmpdir(), "emdash-export-d1-"));
		fixture = join(root, "fixture.db");
		const db = createDatabase({ url: `file:${fixture}` });
		await runMigrations(db);
		await db.destroy();
	});

	beforeEach(async () => {
		project = await mkdtemp(join(root, "project-"));
		d1Directory = join(project, ".wrangler/state/v3/d1/miniflare-D1DatabaseObject");
		vi.spyOn(console, "log").mockImplementation(() => {});
		vi.spyOn(process.stderr, "write").mockImplementation(() => true);
	});

	afterEach(() => vi.restoreAllMocks());
	afterAll(async () => {
		await rm(root, { recursive: true, force: true });
	});

	async function addD1(
		name = "0123456789abcdef.sqlite",
		stateDir: ".wrangler" | ".cloudflare" = ".wrangler",
	) {
		const targetDir = join(project, stateDir, "state/v3/d1/miniflare-D1DatabaseObject");
		await mkdir(targetDir, { recursive: true });
		const path = join(targetDir, name);
		await copyFile(fixture, path);
		return path;
	}

	async function run(...args: string[]) {
		await runCommand(exportSeedCommand, { rawArgs: ["--cwd", project, ...args] });
	}

	it.each([".wrangler", ".cloudflare"] as const)(
		"exports the single local D1 database from %s when data.db is absent",
		async (stateDir) => {
			const path = await addD1("0123456789abcdef.sqlite", stateDir);
			const before = await readFile(path);

			await run();

			expect(JSON.parse(vi.mocked(console.log).mock.calls[0]![0])).toMatchObject({ version: "1" });
			expect(process.stderr.write).toHaveBeenCalledWith(`Database: ${path}\n`);
			expect(await readFile(path)).toEqual(before);
		},
		15_000,
	);

	it("prefers an existing data.db even when multiple D1 databases exist", async () => {
		await copyFile(fixture, join(project, "data.db"));
		await addD1();
		await addD1("another.sqlite", ".cloudflare");

		await run();

		expect(process.stderr.write).toHaveBeenCalledWith(`Database: ${join(project, "data.db")}\n`);
	});

	it.each(["--database", "-d"])("honors an explicit %s path over D1 discovery", async (option) => {
		await copyFile(fixture, join(project, "custom.db"));
		await addD1("0123456789abcdef.sqlite", ".cloudflare");

		await run(option, "custom.db");

		expect(process.stderr.write).toHaveBeenCalledWith(`Database: ${join(project, "custom.db")}\n`);
	});

	it("ignores a non-directory .cloudflare path and still discovers a Wrangler D1 database", async () => {
		await writeFile(join(project, ".cloudflare"), "not a directory");
		const path = await addD1("0123456789abcdef.sqlite", ".wrangler");

		await run();

		expect(process.stderr.write).toHaveBeenCalledWith(`Database: ${path}\n`);
	});

	it("does not fall back when an explicitly selected data.db is missing", async () => {
		await addD1();

		await expect(run("--database", "./data.db")).rejects.toThrow();
		expect(console.log).not.toHaveBeenCalled();
	});

	it("lists ambiguous D1 candidates across state directories and asks for --database without exporting", async () => {
		const first = await addD1("0123456789abcdef.sqlite", ".cloudflare");
		const second = await addD1("another.sqlite", ".wrangler");

		await expect(run()).rejects.toThrow(/multiple local D1 databases/i);
		await expect(run()).rejects.toThrow(first);
		await expect(run()).rejects.toThrow(second);
		await expect(run()).rejects.toThrow("--database");
		expect(console.log).not.toHaveBeenCalled();
	});

	it("ignores Wrangler metadata, WAL, SHM, other resources, and directories", async () => {
		const path = await addD1();
		await writeFile(`${path}-wal`, "");
		await writeFile(`${path}-shm`, "");
		await writeFile(join(d1Directory, "metadata.sqlite"), "");
		await mkdir(join(d1Directory, "directory.sqlite"));
		const otherResource = join(project, ".wrangler/state/v3/do");
		await mkdir(otherResource, { recursive: true });
		await copyFile(fixture, join(otherResource, "other.sqlite"));

		await run();

		expect(process.stderr.write).toHaveBeenCalledWith(`Database: ${path}\n`);
	});

	it("explains how to initialize or select a database when none exists", async () => {
		await expect(run()).rejects.toThrow(/no local database found/i);
		await expect(run()).rejects.toThrow("--database");
		expect(console.log).not.toHaveBeenCalled();
	});
});
