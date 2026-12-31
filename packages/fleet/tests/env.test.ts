import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { envVariable, gitTracking, loadFleetEnv } from "../src/env.js";
import { FleetUsageError } from "../src/errors.js";
import { git as gitIn } from "./helpers/git.js";

let dir: string;
let fleet: { configPath: string };

beforeEach(async () => {
	dir = await realpath(await mkdtemp(join(tmpdir(), "emdash-fleet-env-")));
	fleet = { configPath: join(dir, "fleet.config.ts") };
});

afterEach(async () => {
	vi.unstubAllEnvs();
	await rm(dir, { recursive: true, force: true });
});

function git(...args: string[]): void {
	gitIn(dir, ...args);
}

async function envError(run: Promise<unknown>): Promise<FleetUsageError> {
	try {
		await run;
	} catch (error) {
		if (error instanceof FleetUsageError) return error;
		throw error;
	}
	throw new Error("expected the env files to be rejected");
}

describe("loadFleetEnv", () => {
	it("reads .env and then .env.local beside the config, the later file winning", async () => {
		await writeFile(join(dir, ".env"), "EMDASH_TOKEN_BAKERY=from-env\nEMDASH_TOKEN_MILL=mill\n");
		await writeFile(join(dir, ".env.local"), "EMDASH_TOKEN_BAKERY=from-local\n");

		const loaded = await loadFleetEnv(fleet, { cwd: tmpdir(), env: {} });

		expect(loaded.env).toEqual({ EMDASH_TOKEN_BAKERY: "from-local", EMDASH_TOKEN_MILL: "mill" });
		expect(loaded.files).toEqual([join(dir, ".env"), join(dir, ".env.local")]);
		expect(loaded.unchecked).toEqual([]);
	});

	it("keeps a variable the environment sets, even an empty one", async () => {
		await writeFile(join(dir, ".env"), "EMDASH_TOKEN_BAKERY=file\nEMDASH_TOKEN_MILL=file\n");

		const loaded = await loadFleetEnv(fleet, {
			env: { EMDASH_TOKEN_BAKERY: "injected", EMDASH_TOKEN_MILL: "", PATH: "/usr/bin" },
		});

		expect(loaded.env).toEqual({
			EMDASH_TOKEN_BAKERY: "injected",
			EMDASH_TOKEN_MILL: "",
			PATH: "/usr/bin",
		});
	});

	it("keeps a file's variables out of the process environment", async () => {
		await writeFile(join(dir, ".env"), "EMDASH_TOKEN_BAKERY=file\n");
		vi.stubEnv("EMDASH_TOKEN_MILL", "injected");

		const loaded = await loadFleetEnv(fleet);

		expect(loaded.env).toMatchObject({
			EMDASH_TOKEN_BAKERY: "file",
			EMDASH_TOKEN_MILL: "injected",
		});
		expect(process.env).not.toHaveProperty("EMDASH_TOKEN_BAKERY");
	});

	it("returns the environment unchanged when there's no env file", async () => {
		const loaded = await loadFleetEnv(fleet, { env: { EMDASH_TOKEN_BAKERY: "injected" } });

		expect(loaded).toEqual({
			env: { EMDASH_TOKEN_BAKERY: "injected" },
			files: [],
			unchecked: [],
		});
	});

	it.runIf(process.platform !== "win32")("reads a default file that is a pipe", async () => {
		execFileSync("mkfifo", [join(dir, ".env")]);

		const [loaded] = await Promise.all([
			loadFleetEnv(fleet, { env: {} }),
			writeFile(join(dir, ".env"), "EMDASH_TOKEN_BAKERY=piped\n"),
		]);

		expect(loaded.env.EMDASH_TOKEN_BAKERY).toBe("piped");
	});

	it("reads the files named instead of the default ones, relative to the working directory", async () => {
		await mkdir(join(dir, "secrets"));
		await writeFile(join(dir, ".env"), "EMDASH_TOKEN_BAKERY=default\nONLY_DEFAULT=1\n");
		await writeFile(join(dir, "secrets/a.env"), "EMDASH_TOKEN_BAKERY=a\nONLY_A=1\n");
		await writeFile(join(dir, "secrets/b.env"), "EMDASH_TOKEN_BAKERY=b\n");

		const loaded = await loadFleetEnv(fleet, {
			envFiles: ["a.env", "b.env"],
			cwd: join(dir, "secrets"),
			env: {},
		});

		expect(loaded.env).toEqual({ EMDASH_TOKEN_BAKERY: "b", ONLY_A: "1" });
		expect(loaded.files).toEqual([join(dir, "secrets/a.env"), join(dir, "secrets/b.env")]);
	});

	it("stops when a named file doesn't exist", async () => {
		const error = await envError(loadFleetEnv(fleet, { envFiles: ["ci.env"], cwd: dir, env: {} }));

		expect(error.code).toBe("ENV_FILE_NOT_FOUND");
		expect(error.message).toContain(join(dir, "ci.env"));
	});

	it("takes a file's values as text and runs nothing in them", async () => {
		const marker = join(dir, "ran");
		await writeFile(
			join(dir, ".env"),
			`A=$(touch ${marker})\nB=\`touch ${marker}\`\nC=$HOME\nexport D="two words"\n`,
		);

		const loaded = await loadFleetEnv(fleet, { env: { HOME: "/home/operator" } });

		expect(loaded.env).toMatchObject({
			A: `$(touch ${marker})`,
			B: `touch ${marker}`,
			C: "$HOME",
			D: "two words",
		});
		expect(existsSync(marker)).toBe(false);
	});

	describe("in a Git repository", () => {
		beforeEach(() => {
			git("init", "--quiet");
		});

		it.each([
			{ file: ".env", options: {} },
			{ file: ".env.local", options: {} },
			{ file: "ci.env", options: { envFiles: ["ci.env"] } },
			{ file: "secrets/ci.env", options: { envFiles: ["secrets/ci.env"] } },
		])("stops at $file when Git tracks it", async ({ file, options }) => {
			await mkdir(dirname(join(dir, file)), { recursive: true });
			await writeFile(join(dir, file), "EMDASH_TOKEN_BAKERY=ec_pat_token\n");
			git("add", "--force", file);

			const error = await envError(loadFleetEnv(fleet, { ...options, cwd: dir, env: {} }));

			expect(error.code).toBe("ENV_FILE_TRACKED");
			expect(error.message).toContain(join(dir, file));
			expect(error.message).not.toContain("ec_pat_token");
		});

		it.each([
			{ variable: "GIT_DIR", path: ".git" },
			{ variable: "GIT_INDEX_FILE", path: ".git/index" },
		])(
			"asks the file's own repository when $variable names another one",
			async ({ variable, path }) => {
				const other = await realpath(await mkdtemp(join(tmpdir(), "emdash-fleet-other-")));
				try {
					gitIn(other, "init", "--quiet");
					await writeFile(join(dir, ".env"), "EMDASH_TOKEN_BAKERY=secret\n");
					git("add", "--force", ".env");
					vi.stubEnv(variable, join(other, path));

					const error = await envError(loadFleetEnv(fleet, { env: {} }));

					expect(error.code).toBe("ENV_FILE_TRACKED");
				} finally {
					await rm(other, { recursive: true, force: true });
				}
			},
		);

		it.skipIf(process.platform === "win32")("gives Git none of the credentials", async () => {
			await writeFile(join(dir, ".env"), "EMDASH_TOKEN_BAKERY=secret\n");
			const bin = join(dir, "bin");
			const seen = join(dir, "seen.txt");
			await mkdir(bin);
			await writeFile(join(bin, "git"), `#!/bin/sh\n/usr/bin/env > "${seen}"\nexit 1\n`, {
				mode: 0o755,
			});
			vi.stubEnv("PATH", bin);
			vi.stubEnv("EMDASH_TOKEN_CAFE", "exported");
			vi.stubEnv("HTTPS_PROXY", "http://operator:secret@proxy.example.com");

			await loadFleetEnv(fleet, { env: {} });

			const names = (await readFile(seen, "utf8")).split("\n").map((line) => line.split("=")[0]);
			expect(names).toContain("HOME");
			expect(names).not.toContain("EMDASH_TOKEN_CAFE");
			expect(names).not.toContain("HTTPS_PROXY");
		});

		it("stops at a file that Git tracks under the same name in another case", async (context) => {
			await writeFile(join(dir, ".Env"), "EMDASH_TOKEN_BAKERY=secret\n");
			// A file system that tells `.Env` from `.env` has no `.env` to read here.
			if (!existsSync(join(dir, ".env"))) return context.skip();
			git("add", "--force", ".Env");

			const error = await envError(loadFleetEnv(fleet, { env: {} }));

			expect(error.code).toBe("ENV_FILE_TRACKED");
		});

		it("stops at a link to a file that Git tracks", async () => {
			await writeFile(join(dir, "shared.env"), "EMDASH_TOKEN_BAKERY=secret\n");
			git("add", "--force", "shared.env");
			await symlink("shared.env", join(dir, ".env"));

			const error = await envError(loadFleetEnv(fleet, { env: {} }));

			expect(error.code).toBe("ENV_FILE_TRACKED");
		});

		it("stops at a link that Git tracks, to a file that it doesn't", async () => {
			await writeFile(join(dir, ".gitignore"), "real.env\n");
			await writeFile(join(dir, "real.env"), "EMDASH_TOKEN_BAKERY=secret\n");
			await symlink("real.env", join(dir, ".env"));
			git("add", "--force", ".env");

			const error = await envError(loadFleetEnv(fleet, { env: {} }));

			expect(error.code).toBe("ENV_FILE_TRACKED");
		});

		it("stops at a link that has replaced a file that Git tracks", async () => {
			await writeFile(join(dir, ".gitignore"), "real.env\n");
			await writeFile(join(dir, ".env"), "EMDASH_TOKEN_BAKERY=committed\n");
			git("add", "--force", ".env");
			await rm(join(dir, ".env"));
			await writeFile(join(dir, "real.env"), "EMDASH_TOKEN_BAKERY=secret\n");
			await symlink("real.env", join(dir, ".env"));

			const error = await envError(loadFleetEnv(fleet, { env: {} }));

			expect(error.code).toBe("ENV_FILE_TRACKED");
		});

		// Windows has no file names with a colon.
		it.skipIf(process.platform === "win32")(
			"stops at a tracked file whose name starts with a colon",
			async () => {
				await writeFile(join(dir, ":local.env"), "EMDASH_TOKEN_BAKERY=secret\n");
				git("--literal-pathspecs", "add", "--force", ":local.env");

				const error = await envError(
					loadFleetEnv(fleet, { envFiles: [":local.env"], cwd: dir, env: {} }),
				);

				expect(error.code).toBe("ENV_FILE_TRACKED");
			},
		);

		it("reads an untracked file whose name, read as a pattern, matches a tracked one", async () => {
			await writeFile(join(dir, "a.env"), "OTHER=1\n");
			git("add", "--force", "a.env");
			await writeFile(join(dir, "[a].env"), "EMDASH_TOKEN_BAKERY=secret\n");

			const loaded = await loadFleetEnv(fleet, { envFiles: ["[a].env"], cwd: dir, env: {} });

			expect(loaded.env).toEqual({ EMDASH_TOKEN_BAKERY: "secret" });
		});

		it.skipIf(process.platform === "win32")("stops when Git doesn't answer in time", async () => {
			const bin = join(dir, "bin");
			await mkdir(bin);
			await writeFile(join(bin, "git"), "#!/bin/sh\nexec sleep 5\n", { mode: 0o755 });
			await writeFile(join(dir, ".env"), "EMDASH_TOKEN_BAKERY=secret\n");
			vi.stubEnv("PATH", `${bin}${delimiter}${process.env.PATH}`);

			const error = await envError(gitTracking(join(dir, ".env"), { timeoutMs: 100 }));

			expect(error.code).toBe("ENV_FILE_UNCHECKED");
			expect(error.message).toContain("within 0.1 seconds");
		});

		it("reads a file that Git doesn't track", async () => {
			await writeFile(join(dir, ".gitignore"), ".env\n");
			await writeFile(join(dir, ".env"), "EMDASH_TOKEN_BAKERY=secret\n");
			git("add", ".gitignore");

			const loaded = await loadFleetEnv(fleet, { env: {} });

			expect(loaded.env).toEqual({ EMDASH_TOKEN_BAKERY: "secret" });
			expect(loaded.unchecked).toEqual([]);
		});

		it("reads the file and reports it as unchecked when Git isn't installed", async () => {
			await writeFile(join(dir, ".env"), "EMDASH_TOKEN_BAKERY=secret\n");
			git("add", "--force", ".env");
			vi.stubEnv("PATH", join(dir, "no-git-here"));

			const loaded = await loadFleetEnv(fleet, { env: {} });

			expect(loaded.env).toEqual({ EMDASH_TOKEN_BAKERY: "secret" });
			expect(loaded.unchecked).toEqual([join(dir, ".env")]);
		});

		it("stops when Git can't read the repository", async () => {
			await rm(join(dir, ".git"), { recursive: true });
			await writeFile(join(dir, ".git"), "gitdir: /nonexistent/repository\n");
			await writeFile(join(dir, ".env"), "EMDASH_TOKEN_BAKERY=secret\n");

			const error = await envError(loadFleetEnv(fleet, { env: {} }));

			expect(error.code).toBe("ENV_FILE_UNCHECKED");
			expect(error.message).toContain(join(dir, ".env"));
		});
	});
});

describe("envVariable", () => {
	it("tells a variable that is set but empty from one that isn't set", () => {
		const env = { FILLED: "value", EMPTY: "" };

		expect(envVariable(env, "FILLED")).toEqual({ state: "set", value: "value" });
		expect(envVariable(env, "EMPTY")).toEqual({ state: "empty" });
		expect(envVariable(env, "MISSING")).toEqual({ state: "unset" });
	});
});
