import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { git } from "./helpers/git.js";
import { emdashSite, serve, stopServers, type TestServer } from "./helpers/sites.js";

const CLI = fileURLToPath(new URL("../dist/cli.mjs", import.meta.url));
const AGENCY = fileURLToPath(new URL("fixtures/agency", import.meta.url));

// Node.js before 22.18 runs TypeScript only behind this flag.
const STRIP_TYPES = process.features.typescript ? [] : ["--experimental-strip-types"];

function runCli(
	args: string[],
	cwd: string,
	nodeFlags: string[] = STRIP_TYPES,
	env: Record<string, string> = {},
) {
	return new Promise<{ code: number; stdout: string; stderr: string }>((resolve) => {
		execFile(
			process.execPath,
			["--no-warnings", ...nodeFlags, CLI, ...args],
			{ cwd, env: { ...process.env, NO_COLOR: "1", ...env } },
			(error, stdout, stderr) => {
				resolve({ code: typeof error?.code === "number" ? error.code : 0, stdout, stderr });
			},
		);
	});
}

describe("emdash-fleet list", () => {
	let dir: string;

	beforeEach(async () => {
		dir = await realpath(await mkdtemp(join(tmpdir(), "emdash-fleet-")));
	});

	afterEach(async () => {
		await rm(dir, { recursive: true, force: true });
	});

	it("prints every site with its URL, layout and groups, in config order", async () => {
		const result = await runCli(["list"], AGENCY);

		expect(result.code).toBe(0);
		expect(result.stdout.trimEnd().split("\n")).toEqual([
			"KEY      URL                          LAYOUT  GROUPS",
			"bakery   https://bakery.example.com   shared  clients",
			"harbour  https://harbour.example.com  repo    clients, priority",
			"lantern  https://lantern.example.org  shared  -",
		]);
	});

	it("keeps control characters in a URL or a group out of the terminal, and letters as they are", async () => {
		const groups = ["kunden\u0007\u202e", "\u2066b\u00e4ckerei"];
		await writeFile(
			join(dir, "fleet.config.ts"),
			`export default ${JSON.stringify({
				name: "agency",
				sites: {
					bakery: {
						url: "https://b\u00e4ckerei.example.com/\u001b",
						layout: "shared",
						groups,
					},
				},
			})};\n`,
		);

		const result = await runCli(["list"], dir);
		const json = await runCli(["list", "--json"], dir);

		expect(result.code).toBe(0);
		for (const character of ["\u001b", "\u202e", "\u0007", "\u2066"]) {
			expect(result.stdout).not.toContain(character);
			expect(json.stdout).not.toContain(character);
		}
		expect(JSON.parse(json.stdout).sites[0].groups).toEqual(groups);
		expect(result.stdout).toContain("https://b\u00e4ckerei.example.com/?");
		expect(result.stdout).toContain("kunden??, ?b\u00e4ckerei");
	});

	it("prints the command result as JSON", async () => {
		const result = await runCli(["list", "--json"], AGENCY);

		expect(result.code).toBe(0);
		expect(JSON.parse(result.stdout)).toEqual({
			command: "list",
			sites: [
				{
					key: "bakery",
					status: "done",
					steps: [],
					url: "https://bakery.example.com",
					layout: "shared",
					groups: ["clients"],
				},
				{
					key: "harbour",
					status: "done",
					steps: [],
					url: "https://harbour.example.com",
					layout: "repo",
					groups: ["clients", "priority"],
				},
				{
					key: "lantern",
					status: "done",
					steps: [],
					url: "https://lantern.example.org",
					layout: "shared",
					groups: [],
				},
			],
			summary: { done: 3, failed: 0, skipped: 0, waiting: 0 },
		});
	});

	it("reads the config named with --config from another directory", async () => {
		const result = await runCli(["list", "--config", join(AGENCY, "fleet.config.ts")], dir);

		expect(result.code).toBe(0);
		expect(result.stdout).toContain("harbour");
	});

	it("says so when the config lists no sites", async () => {
		await writeFile(
			join(dir, "fleet.config.ts"),
			'export default { name: "agency", sites: {} };\n',
		);

		const result = await runCli(["list"], dir);

		expect(result.code).toBe(0);
		expect(result.stdout).toBe(`${join(dir, "fleet.config.ts")} lists no sites.\n`);
	});

	it("exits 2 when the working directory has no fleet.config.ts", async () => {
		const result = await runCli(["list"], dir);

		expect(result.code).toBe(2);
		expect(result.stderr).toContain(`No fleet.config.ts in ${dir}`);
		expect(result.stdout).toBe("");
	});

	it("exits 2 when the file named with --config doesn't exist", async () => {
		const result = await runCli(["list", "--config", "sites/fleet.config.ts"], dir);

		expect(result.code).toBe(2);
		expect(result.stderr).toContain(join(dir, "sites/fleet.config.ts"));
	});

	it("exits 2 without a stack trace when the config doesn't parse", async () => {
		await writeFile(join(dir, "fleet.config.ts"), "export default {\n");

		const result = await runCli(["list"], dir);

		expect(result.code).toBe(2);
		expect(result.stderr).toContain("Couldn't load");
		expect(result.stderr).not.toMatch(/\n\s+at /);
	});

	it("exits 2 when the config throws while it loads", async () => {
		await writeFile(
			join(dir, "fleet.config.ts"),
			'throw new Error("EMDASH_SITES is not set");\nexport default {};\n',
		);

		const result = await runCli(["list"], dir);

		expect(result.code).toBe(2);
		expect(result.stderr).toContain("EMDASH_SITES is not set");
	});

	it("keeps control characters in a config error out of the terminal", async () => {
		await writeFile(
			join(dir, "fleet.config.ts"),
			`throw new Error(${JSON.stringify("Site list \u001b[2J\u202e not found")});\nexport default {};\n`,
		);

		const result = await runCli(["list"], dir);

		expect(result.code).toBe(2);
		expect(result.stderr).toContain("Site list ?[2J? not found");
	});

	it("exits 2 and names the wrong value when the config is invalid", async () => {
		await writeFile(
			join(dir, "fleet.config.ts"),
			'export default { name: "agency", sites: { bakery: { url: "bakery.example.com", layout: "shared" } } };\n',
		);

		const result = await runCli(["list"], dir);

		expect(result.code).toBe(2);
		expect(result.stderr).toContain("sites.bakery.url: must be an http or https URL");
		expect(result.stdout).toBe("");
	});

	it("exits 2 when the config has no default export", async () => {
		await writeFile(join(dir, "fleet.config.ts"), "export const sites = {};\n");

		const result = await runCli(["list"], dir);

		expect(result.code).toBe(2);
		expect(result.stderr).toContain("has no default export");
	});

	it("exits 2 and names the Node.js version it needs when Node.js can't run TypeScript", async () => {
		const result = await runCli(["list"], AGENCY, ["--no-experimental-strip-types"]);

		expect(result.code).toBe(2);
		expect(result.stderr).toContain("Use Node.js 22.18 or later");
		expect(result.stdout).toBe("");
	});
});

describe("emdash-fleet status", () => {
	const DEPLOYMENT = "3f2a9c1e-5d47-4b0a-9c5e-1f2d3a4b5c6d";

	let dir: string;
	let bakery: TestServer;
	let mill: TestServer;

	beforeEach(async () => {
		dir = await realpath(await mkdtemp(join(tmpdir(), "emdash-fleet-")));
		await mkdir(join(dir, "store"));
		bakery = await serve(
			emdashSite({ version: "1.5.0", deploymentId: DEPLOYMENT, token: "secret", latest: "1.6.0" }),
		);
		mill = await serve(emdashSite({ version: "1.6.0", deploymentId: "build-42" }));
	});

	afterEach(async () => {
		await stopServers();
		await rm(dir, { recursive: true, force: true });
	});

	async function writeConfig(sites: Record<string, object>) {
		const config = { name: "agency", defaults: { layout: "shared", groups: ["clients"] }, sites };
		await writeFile(join(dir, "fleet.config.ts"), `export default ${JSON.stringify(config)};\n`);
	}

	function runStatus(args: string[] = [], env: Record<string, string> = {}) {
		return runCli(["status", ...args], dir, STRIP_TYPES, {
			XDG_CONFIG_HOME: join(dir, "store"),
			...env,
		});
	}

	it("prints every site's version, deployment and reachability, and exits 1 when a site doesn't answer", async () => {
		const lantern = await serve(emdashSite({}));
		await lantern.close();
		await writeConfig({
			bakery: { url: bakery.url, tokenEnv: "EMDASH_TOKEN_BAKERY" },
			mill: { url: mill.url },
			lantern: { url: lantern.url },
		});

		const result = await runStatus([], { EMDASH_TOKEN_BAKERY: "secret" });

		expect(result.stdout.trimEnd().split("\n")).toEqual([
			"KEY      VERSION  LATEST  DEPLOYMENT  REACHABLE  HTTP  NOTE",
			"bakery   1.5.0    1.6.0   3f2a9c1e    yes        200   update available",
			"mill     1.6.0    -       build-42    yes        200   no token",
			`lantern  -        -       -           no         -     no answer from ${lantern.url}: ECONNREFUSED`,
		]);
		expect(result.code).toBe(1);
	});

	it("exits 0 and prints the command result as JSON when every site answers", async () => {
		await writeConfig({ mill: { url: mill.url } });

		const result = await runStatus(["--json"]);

		expect(result.code).toBe(0);
		expect(JSON.parse(result.stdout)).toEqual({
			command: "status",
			sites: [
				{
					key: "mill",
					status: "done",
					steps: [
						{ name: "health", status: "done" },
						{ name: "latest", status: "skipped", detail: "no token" },
					],
					url: mill.url,
					layout: "shared",
					reachable: true,
					httpStatus: 200,
					version: "1.6.0",
					deploymentId: "build-42",
					token: "none",
				},
			],
			summary: { done: 1, failed: 0, skipped: 0, waiting: 0 },
		});
	});

	it("exits 3 when a site refuses its token and no site failed", async () => {
		await writeConfig({
			bakery: { url: bakery.url, tokenEnv: "EMDASH_TOKEN_BAKERY" },
			mill: { url: mill.url },
		});

		const result = await runStatus([], { EMDASH_TOKEN_BAKERY: "revoked" });

		expect(result.code).toBe(3);
		expect(result.stdout).toContain("the site refused the token (HTTP 401)");
	});

	it("says on stderr when a renewed token couldn't be saved, and still exits 0", async (context) => {
		// A read-only directory stops neither root nor a write on Windows.
		if (process.platform === "win32" || process.getuid?.() === 0) return context.skip();
		const harbour = await serve(
			emdashSite({ version: "1.5.0", token: "renewed", refreshToken: "refresh" }),
		);
		const store = join(dir, "store", "emdash");
		await mkdir(store);
		await writeFile(
			join(store, "auth.json"),
			JSON.stringify({
				[harbour.url]: {
					accessToken: "expired",
					refreshToken: "refresh",
					expiresAt: new Date(Date.now() - 3_600_000).toISOString(),
				},
			}),
		);
		await chmod(store, 0o500);
		await writeConfig({ harbour: { url: harbour.url } });

		try {
			const result = await runStatus();

			expect(result.code).toBe(0);
			expect(result.stderr).toContain("couldn't save the renewed token of harbour");
			expect(
				harbour.requests.find((request) => request.path.endsWith("/core-update"))?.headers
					.authorization,
			).toBe("Bearer renewed");
		} finally {
			await chmod(store, 0o700);
		}
	});

	it("keeps control characters a site reports out of the table and the JSON", async () => {
		const odd = await serve(emdashSite({ version: "1.5.0", deploymentId: "prod\u202e\u009b31m" }));
		await writeConfig({ odd: { url: odd.url } });

		const table = await runStatus();
		const json = await runStatus(["--json"]);

		expect(table.stdout).toContain("odd  1.5.0    -       -");
		expect(table.stdout).toMatch(/deployment ID isn't shown.*; no token/);
		expect(table.stdout + json.stdout).not.toMatch(/[\u202e\u009b]/);
	});

	it("says a deployment ID was left out beside the failure of a site", async () => {
		const odd = await serve(
			emdashSite({ version: "1.5.0", deploymentId: "x".repeat(129), updateStatus: 500 }),
		);
		await writeConfig({ odd: { url: odd.url, tokenEnv: "EMDASH_TOKEN_ODD" } });

		const result = await runStatus([], { EMDASH_TOKEN_ODD: "secret" });

		expect(result.code).toBe(1);
		expect(result.stdout).toMatch(
			/deployment ID isn't shown.*; couldn't read the newest version: HTTP 500/,
		);
	});

	it("keeps a damaged header name out of the NOTE column", async () => {
		const store = join(dir, "store", "emdash");
		await mkdir(store);
		await writeFile(
			join(store, "auth.json"),
			JSON.stringify({
				[mill.url]: {
					accessToken: "stored",
					refreshToken: "refresh",
					expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
					customHeaders: { "X-Odd\u001b[2J": "one\ntwo" },
				},
			}),
		);
		await writeConfig({ mill: { url: mill.url } });

		const result = await runStatus();

		expect(result.code).toBe(1);
		expect(result.stdout).toContain("the name of a stored header holds a character");
		expect(result.stdout).not.toContain("X-Odd");
		expect(result.stdout).not.toContain("\u001b");
	});

	it("prints a deployment ID with letters outside ASCII as it is", async () => {
		const shop = await serve(emdashSite({ version: "1.5.0", deploymentId: "b\u00e4ckerei-42" }));
		await writeConfig({ shop: { url: shop.url } });

		const result = await runStatus();

		expect(result.stdout).toContain("b\u00e4ckerei-42");
	});

	it.each([
		{ args: ["--site", "mill", "--site", "bakery"], keys: ["bakery", "mill"] },
		{ args: ["--group", "priority", "--group", "internal"], keys: ["bakery", "harbour"] },
		{ args: ["--site", "mill", "--group", "internal"], keys: ["mill", "harbour"] },
		{ args: ["--all"], keys: ["bakery", "mill", "harbour"] },
	])("reads the sites selected with $args", async ({ args, keys }) => {
		await writeConfig({
			bakery: { url: bakery.url, groups: ["clients", "priority"] },
			mill: { url: mill.url },
			harbour: { url: mill.url, groups: ["internal"] },
		});

		const result = await runStatus([...args, "--json"]);

		expect(result.code).toBe(0);
		const sites: { key: string }[] = JSON.parse(result.stdout).sites;
		expect(sites.map((site) => site.key)).toEqual(keys);
	});

	it.each([
		{ args: ["--site", "bakry"], names: 'no site "bakry"' },
		{ args: ["--group", "customers"], names: 'the group "customers"' },
		{ args: ["--all", "--site", "bakery"], names: "--all can't be combined" },
	])("exits 2 without reading a site for the selection $args", async ({ args, names }) => {
		await writeConfig({ bakery: { url: bakery.url } });

		const result = await runStatus(args);

		expect(result.code).toBe(2);
		expect(result.stderr).toContain(names);
		expect(result.stdout).toBe("");
		expect(bakery.requests).toEqual([]);
	});

	describe("with env files", () => {
		beforeEach(async () => {
			await writeConfig({ bakery: { url: bakery.url, tokenEnv: "EMDASH_TOKEN_BAKERY" } });
		});

		function sentToken(): string | undefined {
			return bakery.requests.find((request) => request.path.endsWith("/core-update"))?.headers
				.authorization;
		}

		it("takes a token from .env beside the config and names the file on stderr", async () => {
			await writeFile(join(dir, ".env"), "EMDASH_TOKEN_BAKERY=secret\n");

			const result = await runStatus();

			expect(result.code).toBe(0);
			expect(sentToken()).toBe("Bearer secret");
			expect(result.stderr).toBe(`emdash-fleet: loaded ${join(dir, ".env")}\n`);
		});

		it("says on stderr that an env file wasn't checked when Git isn't installed", async () => {
			await writeFile(join(dir, ".env"), "EMDASH_TOKEN_BAKERY=secret\n");
			git(dir, "init", "--quiet");

			const result = await runStatus([], { PATH: join(dir, "no-git-here") });

			expect(result.code).toBe(0);
			expect(sentToken()).toBe("Bearer secret");
			expect(result.stderr).toContain(
				`Git isn't installed, so ${join(dir, ".env")} wasn't checked`,
			);
		});

		it("prefers a variable the environment sets to the file's", async () => {
			await writeFile(join(dir, ".env"), "EMDASH_TOKEN_BAKERY=from-file\n");

			await runStatus([], { EMDASH_TOKEN_BAKERY: "secret" });

			expect(sentToken()).toBe("Bearer secret");
		});

		it("reads the files named with --env-file instead of .env", async () => {
			await writeFile(join(dir, ".env"), "EMDASH_TOKEN_BAKERY=from-default\n");
			await writeFile(join(dir, "a.env"), "EMDASH_TOKEN_BAKERY=from-a\n");
			await writeFile(join(dir, "b.env"), "EMDASH_TOKEN_BAKERY=secret\n");

			const result = await runStatus(["--env-file", "a.env", "--env-file", "b.env"]);

			expect(sentToken()).toBe("Bearer secret");
			expect(result.stderr).toContain(`loaded ${join(dir, "a.env")}, ${join(dir, "b.env")}`);
		});

		it.runIf(existsSync("/bin/bash"))(
			"exits 2 for an env file that is a pipe, which Node.js empties first",
			async () => {
				const script = '"$0" "$@" --env-file <(echo EMDASH_TOKEN_BAKERY=secret)';
				const result = await new Promise<{ code: unknown; stderr: string }>((resolve) => {
					execFile(
						"/bin/bash",
						["-c", script, process.execPath, ...STRIP_TYPES, CLI, "status"],
						{ cwd: dir, env: { ...process.env, XDG_CONFIG_HOME: join(dir, "store") } },
						(error, _stdout, stderr) => resolve({ code: error?.code ?? 0, stderr }),
					);
				});

				expect(result.code).toBe(2);
				expect(result.stderr).toContain("it is a pipe");
				expect(bakery.requests).toEqual([]);
			},
		);

		it("exits 2 without reading a site when an env file is tracked by Git", async () => {
			await writeFile(join(dir, ".env"), "EMDASH_TOKEN_BAKERY=secret\n");
			git(dir, "init", "--quiet");
			git(dir, "add", "--force", ".env");

			const result = await runStatus();

			expect(result.code).toBe(2);
			expect(result.stderr).toContain(`${join(dir, ".env")} is tracked by Git`);
			expect(result.stdout).toBe("");
			expect(bakery.requests).toEqual([]);
		});
	});
});

describe("emdash-fleet", () => {
	it.each([
		{ args: [], names: "" },
		{ args: ["deploy-all"], names: "Unknown command 'deploy-all'" },
		{ args: ["--json", "list"], names: "Unknown option '--json'" },
		{ args: ["list", "--jsn"], names: "--jsn" },
		{ args: ["list", "--config"], names: "--config" },
		{ args: ["list", "--config="], names: "--config" },
		{ args: ["list", "bakery"], names: "bakery" },
	])("exits 2 without running a command for the arguments $args", async ({ args, names }) => {
		const result = await runCli(args, AGENCY);

		expect(result.code).toBe(2);
		expect(result.stderr).toContain(names);
		expect(result.stderr).toContain("USAGE");
		expect(result.stdout).toBe("");
	});

	it("prints a command's options and exits 0 with --help", async () => {
		const result = await runCli(["list", "--help"], AGENCY);

		expect(result.code).toBe(0);
		expect(result.stdout).toContain("--config");
		expect(result.stdout).not.toContain("https://");
	});
});
