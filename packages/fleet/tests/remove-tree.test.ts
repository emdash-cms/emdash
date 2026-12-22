import { chmodSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FleetUsageError } from "../src/errors.js";
import {
	makeTemporaryDirectory,
	ownTemporaryVariables,
	removeTree,
	sharedAncestor,
	type SharedDirectory,
} from "../src/remove-tree.js";
import { privateDirectory, sharedDirectory } from "./helpers/private-directory.js";

describe.skipIf(process.platform === "win32")("makeTemporaryDirectory", () => {
	let shared: string;
	let own: string;
	const made: string[] = [];

	beforeEach(() => {
		shared = sharedDirectory();
		own = privateDirectory();
		vi.stubEnv("XDG_CACHE_HOME", join(own, "cache"));
	});

	afterEach(async () => {
		vi.unstubAllEnvs();
		for (const run of made.splice(0)) await removeTree(run);
		rmSync(shared, { recursive: true, force: true });
		rmSync(own, { recursive: true, force: true });
	});

	function directory(path: string, mode: number): string {
		mkdirSync(path);
		chmodSync(path, mode);
		return path;
	}

	function entered(path: string): boolean {
		for (let at = path; ; at = dirname(at)) {
			if ((statSync(at).mode & 0o011) === 0) return false;
			if (dirname(at) === at) return true;
		}
	}

	function makeIn(temporary: string): string {
		vi.stubEnv("TMPDIR", temporary);
		const run = makeTemporaryDirectory("test");
		made.push(run);
		return run;
	}

	it("makes the directory in the temporary directory when no other user can write there or above it", () => {
		const temporary = directory(join(own, "tmp"), 0o755);

		expect(dirname(makeIn(temporary))).toBe(temporary);
	});

	it("makes it in the cache directory, for the operator alone, when other users can write above the temporary directory", () => {
		const run = makeIn(directory(join(shared, "tmp"), 0o700));

		expect(dirname(run)).toBe(join(own, "cache", "emdash-fleet"));
		expect(statSync(dirname(run)).mode & 0o777).toBe(0o700);
	});

	it("takes the cache directory in the home directory when XDG_CACHE_HOME is no absolute path", () => {
		vi.stubEnv("XDG_CACHE_HOME", "cache");
		vi.stubEnv("HOME", own);

		expect(dirname(makeIn(shared))).toBe(join(own, ".cache", "emdash-fleet"));
	});

	it("takes a temporary directory that is open to every user but below one they can't enter", () => {
		const open = directory(join(directory(join(own, "closed"), 0o700), "open"), 0o1777);

		expect(dirname(makeIn(open))).toBe(open);
	});

	it("stops when other users can write above the cache directory too, and names both directories", () => {
		vi.stubEnv("XDG_CACHE_HOME", join(shared, "cache"));
		vi.stubEnv("TMPDIR", shared);

		let error: unknown;
		try {
			made.push(makeTemporaryDirectory("test"));
		} catch (caught) {
			error = caught;
		}

		expect(error).toBeInstanceOf(FleetUsageError);
		expect(error).toMatchObject({ code: "TEMPORARY_DIRECTORY_SHARED" });
		const everyone = `every user can write to ${dirname(shared)}`;
		expect((error as Error).message).toContain(`${everyone}, and ${shared} is below it`);
		expect((error as Error).message).toContain(
			`${everyone}, and ${join(shared, "cache", "emdash-fleet")} is below it`,
		);
		expect((error as Error).message).toContain("Set TMPDIR");
		expect((error as Error).message).toContain("not in an env file");
		expect((error as Error).message).not.toContain("write permission away");
	});

	it("says which directory to take the group's write permission from, when that is the operator's own", ({
		skip,
	}) => {
		// A group-writable directory counts only where the group can reach it,
		// which a home or cache directory closed to the group rules out.
		skip(!entered(dirname(own)));
		chmodSync(own, 0o755);
		const cacheHome = directory(join(own, "cache"), 0o775);
		vi.stubEnv("XDG_CACHE_HOME", cacheHome);
		vi.stubEnv("TMPDIR", shared);

		expect(() => makeTemporaryDirectory("test")).toThrow(
			`the group of ${cacheHome} can write to it, and ${join(cacheHome, "emdash-fleet")} is below it. A file above a directory of the run would be read by a package manager or Node that runs in it. Take the group's write permission away from ${cacheHome}, also`,
		);
	});

	it("names no write permission to take away from a directory of the operator's own that every user can write", ({
		skip,
	}) => {
		skip(!entered(dirname(own)));
		chmodSync(own, 0o755);
		const cacheHome = directory(join(own, "cache"), 0o777);
		vi.stubEnv("XDG_CACHE_HOME", cacheHome);
		vi.stubEnv("TMPDIR", shared);

		let message = "";
		try {
			made.push(makeTemporaryDirectory("test"));
		} catch (error) {
			message = (error as Error).message;
		}

		expect(message).toContain(`every user can write to ${cacheHome}`);
		expect(message).not.toContain("write permission away");
	});

	it.each([
		["is empty", ""],
		["is a relative path", "."],
	])(
		"stops when XDG_CACHE_HOME names no cache directory and the home directory %s, and makes none in the working directory",
		(_name, home) => {
			const cwd = process.cwd();
			process.chdir(own);
			let error: unknown;
			try {
				vi.stubEnv("XDG_CACHE_HOME", "");
				vi.stubEnv("HOME", home);
				vi.stubEnv("TMPDIR", shared);
				made.push(makeTemporaryDirectory("test"));
			} catch (caught) {
				error = caught;
			} finally {
				process.chdir(cwd);
			}

			expect(error).toBeInstanceOf(FleetUsageError);
			expect(error).toMatchObject({ code: "TEMPORARY_DIRECTORY_SHARED" });
			expect((error as Error).message).toContain(
				`The cache directory isn't: it has no place (the home directory is ${JSON.stringify(home)}, no absolute path`,
			);
			expect(readdirSync(own)).toEqual([]);
		},
	);

	it("gives a run's processes a temporary directory of their own in the run's directory, when other users can write above the system's", () => {
		const run = makeIn(directory(join(shared, "tmp"), 0o700));

		const variables = ownTemporaryVariables(run);

		expect(Object.keys(variables).toSorted()).toEqual(["TEMP", "TMP", "TMPDIR"]);
		expect(new Set(Object.values(variables)).size).toBe(1);
		expect(dirname(variables.TMPDIR!)).toBe(run);
		expect(statSync(variables.TMPDIR!).mode & 0o777).toBe(0o700);
		expect(ownTemporaryVariables(run)).toEqual(variables);
	});

	it("leaves a run's processes the system's temporary directory when no other user can write there or above it", () => {
		const run = makeIn(directory(join(own, "tmp"), 0o755));

		expect(ownTemporaryVariables(run)).toEqual({});
		expect(readdirSync(run)).toEqual([]);
	});

	it("makes a directory that needs no place of the operator's own in the temporary directory, wherever that is", () => {
		vi.stubEnv("XDG_CACHE_HOME", join(shared, "cache"));
		vi.stubEnv("TMPDIR", shared);

		const run = makeTemporaryDirectory("test", { private: false });
		made.push(run);

		expect(dirname(run)).toBe(shared);
	});
});

describe("sharedAncestor", () => {
	const OPERATOR = 501;
	const OTHER = 502;
	type Entry = [owner: number, mode: number];
	const ROOTS: Record<string, Entry> = { "/": [0, 0o755], "/home": [0, 0o755] };

	function found(tree: Record<string, Entry>, directory: string): SharedDirectory | undefined {
		const all = { ...ROOTS, ...tree };
		return sharedAncestor(directory, OPERATOR, (path) => {
			const [uid, mode] = all[path]!;
			return { uid, mode };
		});
	}

	it.each<[string, Record<string, Entry>, string]>([
		[
			"the operator's own directory below root's",
			{ "/home/me": [OPERATOR, 0o755], "/home/me/.cache": [OPERATOR, 0o755] },
			"/home/me/.cache",
		],
		[
			"a directory open to every user below one that only the operator can enter",
			{ "/home/me": [OPERATOR, 0o700], "/home/me/open": [OPERATOR, 0o1777] },
			"/home/me/open",
		],
	])("finds none for %s", (_name, tree, directory) => {
		expect(found(tree, directory)).toBeUndefined();
	});

	it.each<[string, Record<string, Entry>, string, SharedDirectory]>([
		[
			"a directory that every user can write, like /tmp",
			{ "/tmp": [0, 0o1777] },
			"/tmp",
			{ path: "/tmp", writer: "everyone" },
		],
		[
			"the operator's own directory below one that every user can write",
			{ "/tmp": [0, 0o1777], "/tmp/own": [OPERATOR, 0o700] },
			"/tmp/own",
			{ path: "/tmp", writer: "everyone" },
		],
		[
			"the operator's directory that its group can write, below one the group can enter",
			{ "/home/me": [OPERATOR, 0o750], "/home/me/.cache": [OPERATOR, 0o775] },
			"/home/me/.cache",
			{ path: "/home/me/.cache", writer: "group" },
		],
		[
			"a directory that others can write and its group can't",
			{ "/srv": [OPERATOR, 0o757] },
			"/srv",
			{ path: "/srv", writer: "everyone" },
		],
		[
			"a directory of another user who alone can write it",
			{ "/home/other": [OTHER, 0o755], "/home/other/tmp": [OPERATOR, 0o700] },
			"/home/other/tmp",
			{ path: "/home/other", writer: "owner" },
		],
		[
			"a directory open to every user below one that the operator's group can enter",
			{ "/home/me": [OPERATOR, 0o750], "/home/me/open": [OPERATOR, 0o777] },
			"/home/me/open",
			{ path: "/home/me/open", writer: "everyone" },
		],
		[
			"another user's directory below one that only the operator can enter",
			{ "/home/me": [OPERATOR, 0o700], "/home/me/theirs": [OTHER, 0o755] },
			"/home/me/theirs",
			{ path: "/home/me/theirs", writer: "owner" },
		],
	])("names %s", (_name, tree, directory, expected) => {
		expect(found(tree, directory)).toEqual(expected);
	});
});
