import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";

import { generateEncryptionKey } from "emdash/internal/config/secrets";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { localSiteFetch } from "../src/conformance/index.js";
import { FIXTURE_VERSION, writeProjectFixture } from "../src/conformance/project.js";
import { runCli, STDIN_TERMINAL, STRIP_TYPES } from "./helpers/cli.js";
import { serve, stopServers, type TestServer } from "./helpers/sites.js";

const DIST = new URL("../dist/", import.meta.url);
const require = createRequire(import.meta.url);
const PLATFORM_TOKEN = "local-token-5f1c0d9e7a";
const SITE_TOKEN = "ec_pat_bakery_4b1d";

/**
 * Stands in for the project's `emdash migrate`: applies the real core
 * migrations to the SQLite file it is pointed at, and records how it was run.
 */
function migrateStub(log: string): string {
	const url = (specifier: string) => JSON.stringify(pathToFileURL(require.resolve(specifier)).href);
	return `
import { appendFileSync } from "node:fs";
const { getMigrationStatus, runMigrations } = await import(${url("emdash/db")});
const { createDialect } = await import(${url("emdash/db/sqlite")});
const { Kysely } = await import(${url("kysely")});
const args = process.argv.slice(2);
appendFileSync(${JSON.stringify(log)}, JSON.stringify({ args, cwd: process.cwd(), env: process.env }) + "\\n");
const path = args[args.indexOf("--database") + 1];
const db = new Kysely({ dialect: createDialect({ url: "file:" + path }) });
const before = await getMigrationStatus(db);
const executed = args.includes("--status") ? [] : (await runMigrations(db)).applied;
await db.destroy();
console.log(JSON.stringify({
	target: { kind: "sqlite", fingerprint: "fingerprint-of-" + path },
	knownApplied: before.applied,
	pending: args.includes("--status") ? before.pending : [],
	unknownApplied: [],
	executed,
}));
`;
}

// Each test starts the built CLI several times, which can take more than 5 seconds on a busy runner.
describe("emdash-fleet provision, adopt and reconcile", { timeout: 30_000 }, () => {
	let dir: string;
	let site: TestServer;
	let migrateLog: string;
	let encryptionKey: string;

	beforeEach(async () => {
		dir = await realpath(await mkdtemp(join(tmpdir(), "emdash-fleet-cli-")));
		migrateLog = join(dir, "migrate.log");
		encryptionKey = generateEncryptionKey();
		const answer = localSiteFetch(join(dir, "platform"));
		site = await serve((request, response) => {
			void (async () => {
				const answered = await answer(new URL(request.path, "http://127.0.0.1"));
				response.writeHead(answered.status, { "Content-Type": "application/json" });
				response.end(await answered.text());
			})();
		});

		const project = join(dir, "site");
		await writeProjectFixture(project);
		await mkdir(join(project, "node_modules", "emdash"), { recursive: true });
		await writeFile(
			join(project, "node_modules", "emdash", "package.json"),
			JSON.stringify({ name: "emdash", type: "module", exports: { "./cli": "./cli.mjs" } }),
		);
		await writeFile(join(project, "node_modules", "emdash", "cli.mjs"), migrateStub(migrateLog));
		await writeConfig({ provider: true });
	});

	afterEach(async () => {
		await stopServers();
		await rm(dir, { recursive: true, force: true });
	});

	async function writeConfig(options: { provider: boolean }): Promise<void> {
		await writeFile(
			join(dir, "fleet.config.ts"),
			`import { defineFleet } from ${JSON.stringify(new URL("index.mjs", DIST).href)};
import { localProvider } from ${JSON.stringify(new URL("conformance/index.mjs", DIST).href)};

export default defineFleet({
	name: "agency",
	${
		options.provider
			? `provider: localProvider({ root: ${JSON.stringify(join(dir, "platform"))}, credentialEnv: ["LOCAL_PLATFORM_TOKEN"] }),`
			: ""
	}
	defaults: { layout: "shared", project: "./site" },
	sites: {
		bakery: {
			url: ${JSON.stringify(site.url)},
			tokenEnv: "EMDASH_TOKEN_BAKERY",
			encryptionKeyEnv: "BAKERY_KEY",
		},
		harbour: { layout: "repo", url: ${JSON.stringify(site.url)} },
	},
});
`,
		);
	}

	function fleet(args: string[], env: Record<string, string> = {}, input?: string) {
		return runCli(
			args,
			dir,
			input === undefined ? undefined : [...STRIP_TYPES, ...STDIN_TERMINAL],
			{
				LOCAL_PLATFORM_TOKEN: PLATFORM_TOKEN,
				EMDASH_TOKEN_BAKERY: SITE_TOKEN,
				BAKERY_KEY: encryptionKey,
				...env,
			},
			input,
		);
	}

	function platform(): {
		databases: Record<string, string>;
		deployments: Record<string, { secrets: string[] }>;
		domains: Record<string, string>;
	} {
		return JSON.parse(readFileSync(join(dir, "platform", "platform.json"), "utf8"));
	}

	const PROVISION = ["provision", "bakery", "--admin", "owner@example.com"];

	it("prints an unexpected error without its control characters, and fails", async () => {
		await writeFile(
			join(dir, "fleet.config.ts"),
			`import { defineFleet } from ${JSON.stringify(new URL("index.mjs", DIST).href)};
import { localProvider } from ${JSON.stringify(new URL("conformance/index.mjs", DIST).href)};

const provider = localProvider({ root: ${JSON.stringify(join(dir, "platform"))}, credentialEnv: ["LOCAL_PLATFORM_TOKEN"] });
provider.withContext = () => {
	throw new Error("the provider " + String.fromCharCode(27) + "[2Jbroke");
};

export default defineFleet({
	name: "agency",
	provider,
	defaults: { layout: "shared", project: "./site" },
	sites: { bakery: { url: ${JSON.stringify(site.url)} } },
});
`,
		);

		const result = await fleet(PROVISION);

		expect(result.code).toBe(1);
		expect(result.stderr).toMatch(/the provider .*broke/);
		expect(result.stderr).not.toContain(String.fromCharCode(27));
	});

	it("provisions a site, reports each step and prints the link only when asked to", async () => {
		const result = await fleet([...PROVISION, "--title", "Corner Bakery", "--print-sign-in-link"]);

		expect(result.stderr).toContain("emdash-fleet: bakery: migrate done");
		expect(result.stderr).toContain("emdash-fleet: bakery: domain done");
		expect(result.code).toBe(0);
		const [header, row, , label, link] = result.stdout.trimEnd().split("\n");
		expect(header).toMatch(/^KEY\s+STATUS\s+NOTE$/);
		expect(row).toMatch(/^bakery\s+done\s+open it within 1 hour/);
		expect(label).toBe("Sign-in link for bakery:");
		expect(link).toMatch(
			new RegExp(`^${site.url}/_emdash/api/auth/magic-link/verify\\?token=[\\w-]+&redirect=`),
		);
		expect(result.stderr).not.toContain("token=");
		expect(platform().deployments["emdash-bakery"]?.secrets).toEqual(["EMDASH_ENCRYPTION_KEY"]);

		const again = await fleet(["provision", "bakery"]);
		expect(again.code).toBe(3);
		expect(again.stdout).toMatch(/bakery\s+waiting\s+not created: run the command again/);
		expect(again.stdout).not.toContain("token=");
	});

	it("gives the migration process the platform's credential and no site's token or key", async () => {
		const result = await fleet([...PROVISION, "--json"]);

		expect(result.code).toBe(3);
		expect(JSON.parse(result.stdout)).toMatchObject({
			command: "provision",
			sites: [{ key: "bakery", status: "waiting", version: FIXTURE_VERSION }],
			summary: { waiting: 1, failed: 0 },
		});
		const runs = readFileSync(migrateLog, "utf8")
			.trimEnd()
			.split("\n")
			.map(
				(line) => JSON.parse(line) as { args: string[]; cwd: string; env: Record<string, string> },
			);
		const database = join(dir, "platform", "databases", "emdash-bakery.db");
		expect(runs.map((run) => run.args)).toEqual([
			["migrate", "--status", "--database", database, "--json"],
			[
				"migrate",
				"--expected-target-fingerprint",
				`fingerprint-of-${database}`,
				"--database",
				database,
				"--json",
			],
		]);
		for (const run of runs) {
			expect(run.cwd).toBe(join(dir, "site"));
			expect(run.env.LOCAL_PLATFORM_TOKEN).toBe(PLATFORM_TOKEN);
			expect(run.env).not.toHaveProperty("EMDASH_TOKEN_BAKERY");
			expect(run.env).not.toHaveProperty("BAKERY_KEY");
		}
		for (const output of [result.stdout, result.stderr]) {
			expect(output).not.toContain(PLATFORM_TOKEN);
			expect(output).not.toContain(encryptionKey);
			expect(output).not.toContain(SITE_TOKEN);
		}
	});

	it("reads the credentials from .env beside the config", async () => {
		await writeFile(
			join(dir, ".env"),
			`LOCAL_PLATFORM_TOKEN=${PLATFORM_TOKEN}\nBAKERY_KEY=${encryptionKey}\n`,
		);

		const result = await runCli([...PROVISION, "--print-sign-in-link"], dir);

		expect(result.stderr).toContain(`emdash-fleet: loaded ${join(dir, ".env")}`);
		expect(result.code).toBe(0);
	});

	it("shows in a dry run what it would do, and creates nothing", async () => {
		const result = await fleet([...PROVISION, "--dry-run"]);

		expect(result.code).toBe(0);
		expect(result.stdout).toContain("create database emdash-bakery");
		expect(result.stdout).toMatch(/bakery\s+skipped/);
		expect(existsSync(join(dir, "platform", "platform.json"))).toBe(false);
		expect(existsSync(migrateLog)).toBe(false);
		expect(result.stdout + result.stderr).not.toContain(PLATFORM_TOKEN);
		expect(result.stdout + result.stderr).not.toContain(encryptionKey);
	});

	it.each([
		{ args: ["provision"], message: "Missing the site's key" },
		{ args: ["provision", "bakery", "corner"], message: "Unexpected argument 'corner'" },
		{ args: ["provision", "bakery"], message: '"bakery" has no Admin yet. Pass --admin <email>.' },
		{
			args: ["provision", "bakery", "--admin", "not-an-email"],
			message: '--admin takes an email address, not "not-an-email"',
		},
		{ args: [...PROVISION, "--link-ttl", "2d"], message: "--link-ttl takes minutes or hours" },
		{ args: [...PROVISION, "--link-ttl", "25h"], message: "1 minute to 24 hours" },
		{ args: [...PROVISION, "--import", "site.emdash"], message: "Unknown option '--import'" },
		{ args: ["provision", "harbour", "--admin", "owner@example.com"], message: "repo layout" },
		{ args: ["provision", "mill", "--admin", "owner@example.com"], message: 'no site "mill"' },
		{ args: ["adopt"], message: "Missing the site's key" },
		{ args: ["reconcile"], message: "--site" },
		{ args: ["reconcile", "--abandon", "bakery", "--all"], message: "--abandon names its site" },
		{ args: ["reconcile", "--all", "--yes"], message: "--yes answers the question of --abandon" },
	])("exits with 2 and changes nothing for $args", async ({ args, message }) => {
		const result = await fleet(args);

		expect(result.stderr).toContain(message);
		expect(result.code).toBe(2);
		expect(existsSync(join(dir, "platform", "platform.json"))).toBe(false);
	});

	it("creates the Admin without the spaces around the --admin address", async () => {
		const result = await fleet([
			"provision",
			"bakery",
			"--admin",
			"  owner@example.com  ",
			"--print-sign-in-link",
		]);

		expect(result.code).toBe(0);
		const database = new DatabaseSync(join(dir, "platform", "databases", "emdash-bakery.db"));
		try {
			expect(database.prepare("SELECT email FROM users").all()).toEqual([
				{ email: "owner@example.com" },
			]);
		} finally {
			database.close();
		}
	});

	it("stops when the key variable holds no valid key, and names the variable only", async () => {
		const result = await fleet(PROVISION, { BAKERY_KEY: "not-a-key-0123456789" });

		expect(result.code).toBe(2);
		expect(result.stderr).toContain("BAKERY_KEY doesn't hold a valid encryption key");
		expect(result.stderr).not.toContain("not-a-key-0123456789");
		expect(existsSync(join(dir, "platform", "platform.json"))).toBe(false);
	});

	it("runs list without a provider, and stops every command that needs one with 2", async () => {
		await writeConfig({ provider: false });

		expect((await fleet(["list"])).code).toBe(0);
		for (const args of [PROVISION, ["reconcile", "--all"], ["adopt", "bakery"]]) {
			// oxlint-disable-next-line no-await-in-loop -- one command at a time
			const result = await fleet(args);
			expect(result.stderr).toContain("names no provider");
			expect(result.code).toBe(2);
		}
		const repo = await fleet(["adopt", "harbour"]);
		expect(repo.stderr).not.toContain("names no provider");
		expect(repo.code).toBe(1);
	});

	it("stops with 2 when the provider's credential is empty", async () => {
		const result = await fleet(PROVISION, { LOCAL_PLATFORM_TOKEN: "" });

		expect(result.code).toBe(2);
		expect(result.stderr).toContain("LOCAL_PLATFORM_TOKEN is set but empty");
	});

	it.each([
		["other\u202e", 'belongs to the fleet "other?"'],
		["other\u001b[31m", "holds a fleet marker this version can't read"],
	])(
		"keeps control characters from a site's database out of the terminal: %j",
		async (fleetName, refusal) => {
			await fleet(PROVISION);
			const database = new DatabaseSync(join(dir, "platform", "databases", "emdash-bakery.db"));
			database
				.prepare("UPDATE options SET value = ? WHERE name = 'emdash:fleet'")
				.run(JSON.stringify({ fleet: fleetName, key: "bakery", origin: "provisioned" }));
			database.close();

			const result = await fleet(PROVISION);

			expect(result.code).toBe(2);
			expect(result.stderr).toContain(refusal);
			expect(result.stderr).not.toContain("\u001b");
			expect(result.stderr).not.toContain("\u202e");
		},
	);

	it("keeps what a library prints during a command out of the --json document", async () => {
		const config = join(dir, "fleet.config.ts");
		const said = ["log", "info", "debug", "dir"].map(
			(method) => `console.${method}("said by ${method}");`,
		);
		await writeFile(
			config,
			readFileSync(config, "utf8").replace("export default", `${said.join("\n")}\nexport default`),
		);

		const result = await fleet([...PROVISION, "--dry-run", "--json"]);

		expect(result.code).toBe(0);
		expect(JSON.parse(result.stdout)).toMatchObject({ sites: [{ key: "bakery" }] });
		for (const method of ["log", "info", "debug", "dir"]) {
			expect(result.stderr).toContain(`said by ${method}`);
		}
	});

	it("prints no control character of the seed", async () => {
		await mkdir(join(dir, "site", "seed"), { recursive: true });
		const file = `missing${String.fromCharCode(27)}[2J.png`;
		await writeFile(
			join(dir, "site", "seed", "seed.json"),
			JSON.stringify({
				version: "1",
				collections: [
					{
						slug: "posts",
						label: "Posts",
						fields: [{ slug: "image", label: "Image", type: "image" }],
					},
				],
				content: {
					posts: [
						{
							id: "hello",
							slug: "hello",
							status: "published",
							data: { image: { $media: { file } } },
						},
					],
				},
			}),
		);

		const result = await fleet(PROVISION);

		expect(result.stderr).toContain("missing?[2J.png");
		expect(result.stderr).not.toContain(String.fromCharCode(27));
	});

	it("adopts a provisioned site and changes nothing", async () => {
		await fleet(PROVISION);
		const before = readFileSync(join(dir, "platform", "platform.json"), "utf8");

		const result = await fleet(["adopt", "bakery", "--json"]);

		expect(result.code).toBe(0);
		expect(
			(JSON.parse(result.stdout) as { sites: { steps: { name: string }[] }[] }).sites[0]?.steps.map(
				(step) => step.name,
			),
		).toEqual(["resources", "database", "marker", "health"]);
		expect(readFileSync(join(dir, "platform", "platform.json"), "utf8")).toBe(before);
	});

	it("reconciles the selected sites and lists resources no entry names", async () => {
		await fleet(PROVISION);

		const result = await fleet(["reconcile", "--all", "--json"]);

		expect(result.code).toBe(0);
		expect(JSON.parse(result.stdout)).toMatchObject({
			command: "reconcile",
			sites: [
				{ key: "bakery", status: "done" },
				{ key: "harbour", status: "skipped" },
			],
			unnamed: [],
		});
	});

	it("prints the resources that no entry names, with the fleet in their marker", async () => {
		await fleet(PROVISION);
		const config = join(dir, "fleet.config.ts");
		await writeFile(config, readFileSync(config, "utf8").replace("bakery: {", "mill: {"));

		const result = await fleet(["reconcile", "--all"]);

		expect(result.code).toBe(0);
		expect(result.stdout).toContain("Resources that no entry names:\n  bakery (fleet agency)");
	});

	it("exits with 1 and says so when it couldn't read the resources that no entry names", async () => {
		await fleet(PROVISION);
		const config = join(dir, "fleet.config.ts");
		const refusing = readFileSync(config, "utf8").replace(
			/provider: (localProvider\(.*\)),/,
			"provider: withoutList($1),",
		);
		await writeFile(
			config,
			`${refusing}
function withoutList(provider) {
	const withContext = provider.withContext.bind(provider);
	provider.withContext = (context) =>
		Object.assign(withContext(context), {
			async listSiteKeys() {
				throw new Error("the platform refused the list");
			},
		});
	return provider;
}
`,
		);

		const result = await fleet(["reconcile", "--all"]);

		expect(result.stdout).toMatch(/bakery\s+done/);
		expect(result.stdout).toContain("Resources that no entry names: the platform refused the list");
		expect(result.code).toBe(1);
	});

	it("abandons only with --yes when there's no terminal to ask on", async () => {
		await fleet(PROVISION);

		const refused = await fleet(["reconcile", "--abandon", "bakery"]);
		expect(refused.code).toBe(2);
		expect(refused.stderr).toContain("Pass --yes");
		expect(platform().databases).toHaveProperty("emdash-bakery");

		const result = await fleet(["reconcile", "--abandon", "bakery", "--yes"]);
		expect(result.code).toBe(0);
		expect(result.stdout).toMatch(/bakery\s+done/);
		expect(platform()).toMatchObject({ databases: {}, deployments: {}, domains: {} });
	});

	it("names the storage that --abandon keeps before it asks", async () => {
		const config = join(dir, "fleet.config.ts");
		await writeFile(
			config,
			readFileSync(config, "utf8").replace(
				"bakery: {",
				'bakery: { resources: { mediaStorage: "shared-media" },',
			),
		);
		await fleet(PROVISION);

		const declined = await fleet(["reconcile", "--abandon", "bakery"], {}, "n\n");

		const [deletes, keeps] = declined.stderr.split("It keeps the storage that the entry names:\n");
		expect(deletes).toContain("  database emdash-bakery\n");
		expect(deletes).not.toContain("shared-media");
		expect(keeps).toMatch(/^ {2}mediaStorage shared-media\nDelete the resources of "bakery"\?/);
	});

	it("abandons on a terminal when the answer is y or yes, and on no other answer", async () => {
		await fleet(PROVISION);

		for (const answer of ["n", "yess", ""]) {
			// oxlint-disable-next-line no-await-in-loop -- one answer at a time
			const declined = await fleet(["reconcile", "--abandon", "bakery"], {}, `${answer}\n`);
			expect(declined.stderr).toContain('Delete the resources of "bakery"? [y/N]');
			expect(declined.stdout).toMatch(/bakery\s+skipped\s+not confirmed/);
		}
		expect(platform().databases).toHaveProperty("emdash-bakery");

		const result = await fleet(["reconcile", "--abandon", "bakery"], {}, " Yes\n");
		expect(result.code).toBe(0);
		expect(result.stdout).toMatch(/bakery\s+done/);
		expect(platform()).toMatchObject({ databases: {}, deployments: {}, domains: {} });
	});
});
