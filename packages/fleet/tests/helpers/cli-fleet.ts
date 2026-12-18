import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { afterEach, beforeEach } from "vitest";

import { localSiteFetch } from "../../src/conformance/index.js";
import { writeProjectFixture } from "../../src/conformance/project.js";
import { runCli } from "./cli.js";
import { serve, stopServers, type RecordedRequest, type TestServer } from "./sites.js";

const DIST = new URL("../../dist/", import.meta.url);
const require = createRequire(import.meta.url);

export const PLATFORM_TOKEN = "local-token-5f1c0d9e7a";
export const SITE_TOKEN = "ec_pat_bakery_4b1d";

export interface MigrateRun {
	args: string[];
	cwd: string;
	env: Record<string, string>;
}

interface PlatformFile {
	databases: Record<string, string>;
	deployments: Record<string, { id: string; database: string; version: string }>;
	schedules: Record<string, string>;
	domains: Record<string, string>;
}

/**
 * Stands in for the project's `emdash migrate`: applies the real core
 * migrations to the SQLite file it is pointed at and records how it was run.
 * `pending.json` in the project names further migrations as pending until an
 * apply, and `check-pending.json` names what `--check` still finds pending.
 */
function migrateStub(log: string): string {
	const url = (specifier: string) => JSON.stringify(pathToFileURL(require.resolve(specifier)).href);
	return `
import { appendFileSync, existsSync, readFileSync, rmSync } from "node:fs";
const { getMigrationStatus, runMigrations } = await import(${url("emdash/db")});
const { createDialect } = await import(${url("emdash/db/sqlite")});
const { Kysely } = await import(${url("kysely")});
const args = process.argv.slice(2);
appendFileSync(${JSON.stringify(log)}, JSON.stringify({ args, cwd: process.cwd(), env: process.env }) + "\\n");
const names = (file) => (existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : []);
const path = args[args.indexOf("--database") + 1];
const db = new Kysely({ dialect: createDialect({ url: "file:" + path }) });
const before = await getMigrationStatus(db);
let pending = [...before.pending, ...names("pending.json")];
let executed = [];
let unknownApplied = [];
if (args.includes("--check")) {
	pending = [...pending, ...names("check-pending.json")];
	unknownApplied = names("check-unknown.json");
} else if (!args.includes("--status")) {
	executed = [...(await runMigrations(db)).applied, ...names("pending.json")];
	rmSync("pending.json", { force: true });
	pending = [];
}
await db.destroy();
console.log(JSON.stringify({
	target: { kind: "sqlite", fingerprint: "fingerprint-of-" + path },
	knownApplied: before.applied,
	pending,
	unknownApplied,
	executed,
}));
if (unknownApplied.length > 0) process.exitCode = 3;
else if (args.includes("--check") && pending.length > 0) process.exitCode = 2;
`;
}

export interface CliFleet {
	/** The directory of the fleet config; the project is `site` in it, the platform `platform`. */
	readonly dir: string;
	readonly site: TestServer;
	/** Answers a request to the site before the platform's health route does. */
	answer?: (request: RecordedRequest) => Response | undefined;
	/** A variable given as `undefined` isn't set for the command. */
	run(args: string[], env?: Record<string, string | undefined>): ReturnType<typeof runCli>;
	/** `corner` adds a second `shared` site, which `provision` hasn't created. */
	writeConfig(options?: { provider?: boolean; corner?: boolean }): Promise<void>;
	platform(): PlatformFile;
	platformText(): string;
	writePlatform(platform: PlatformFile): Promise<void>;
	migrateRuns(): MigrateRun[];
}

/**
 * A fleet for tests that run the built CLI: the local test provider, a project
 * whose `emdash migrate` is a stand-in, the `shared` site `bakery` served over
 * HTTP, and the `repo` site `harbour`.
 */
export function useCliFleet(): CliFleet {
	let dir: string;
	let site: TestServer;

	const fleet: CliFleet = {
		get dir() {
			return dir;
		},
		get site() {
			return site;
		},
		run: (args, env = {}) =>
			runCli(
				args,
				dir,
				undefined,
				Object.fromEntries(
					Object.entries({
						LOCAL_PLATFORM_TOKEN: PLATFORM_TOKEN,
						EMDASH_TOKEN_BAKERY: SITE_TOKEN,
						...env,
					}).filter((entry): entry is [string, string] => entry[1] !== undefined),
				),
			),
		async writeConfig(options = {}) {
			await writeFile(
				join(dir, "fleet.config.ts"),
				`import { defineFleet } from ${JSON.stringify(new URL("index.mjs", DIST).href)};
import { localProvider } from ${JSON.stringify(new URL("conformance/index.mjs", DIST).href)};

export default defineFleet({
	name: "agency",
	${
		options.provider === false
			? ""
			: `provider: localProvider({ root: ${JSON.stringify(join(dir, "platform"))}, credentialEnv: ["LOCAL_PLATFORM_TOKEN"] }),`
	}
	defaults: { layout: "shared", project: "./site" },
	sites: {
		bakery: { url: ${JSON.stringify(site.url)}, tokenEnv: "EMDASH_TOKEN_BAKERY" },
		${options.corner ? `corner: { url: ${JSON.stringify(site.url)} },` : ""}
		harbour: { layout: "repo", url: ${JSON.stringify(site.url)} },
	},
});
`,
			);
		},
		platformText: () => readFileSync(join(dir, "platform", "platform.json"), "utf8"),
		platform: () => JSON.parse(fleet.platformText()),
		writePlatform: (platform) =>
			writeFile(join(dir, "platform", "platform.json"), JSON.stringify(platform, null, "\t")),
		migrateRuns: () =>
			readFileSync(join(dir, "migrate.log"), "utf8")
				.trimEnd()
				.split("\n")
				.map((line) => JSON.parse(line)),
	};

	beforeEach(async () => {
		dir = await realpath(await mkdtemp(join(tmpdir(), "emdash-fleet-cli-")));
		fleet.answer = undefined;
		const health = localSiteFetch(join(dir, "platform"));
		site = await serve((request, response) => {
			void (async () => {
				const answered =
					fleet.answer?.(request) ?? (await health(new URL(request.path, "http://127.0.0.1")));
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
		await writeFile(
			join(project, "node_modules", "emdash", "cli.mjs"),
			migrateStub(join(dir, "migrate.log")),
		);
		await fleet.writeConfig();
	});

	afterEach(async () => {
		await stopServers();
		await rm(dir, { recursive: true, force: true });
	});

	return fleet;
}
