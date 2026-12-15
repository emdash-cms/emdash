import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { checkDoctor, checkSchedulerWiring } from "../../../src/cli/commands/doctor.js";

const temporaryDirectories: string[] = [];

async function createSite(
	config: string,
	worker: string | null,
	configName = "wrangler.jsonc",
): Promise<string> {
	const cwd = await mkdtemp(join(tmpdir(), "emdash-doctor-"));
	temporaryDirectories.push(cwd);
	await mkdir(join(cwd, "src"));
	await writeFile(join(cwd, configName), config);
	if (worker !== null) await writeFile(join(cwd, "src/worker.ts"), worker);
	return cwd;
}

afterEach(async () => {
	await Promise.all(
		temporaryDirectories
			.splice(0)
			.map((directory) => rm(directory, { recursive: true, force: true })),
	);
});

async function createCloudflareConfigSite(
	config: string,
	worker: string | null,
	configName = "cloudflare.config.ts",
	packageLayout: "direct" | "nested-vite-plugin" | "nested-cf-bin-only" = "direct",
): Promise<string> {
	const cwd = await createSite(config, worker, configName);
	await writeFile(join(cwd, "package.json"), JSON.stringify({ name: "site", type: "module" }));
	const targetDir =
		packageLayout === "direct"
			? join(cwd, "node_modules", "@cloudflare", "config")
			: packageLayout === "nested-cf-bin-only"
				? join(cwd, "node_modules", "cf", "node_modules", "@cloudflare", "config")
				: join(
						cwd,
						"node_modules",
						"@astrojs",
						"cloudflare",
						"node_modules",
						"@cloudflare",
						"vite-plugin",
						"node_modules",
						"@cloudflare",
						"config",
					);
	await mkdir(targetDir, { recursive: true });
	if (packageLayout === "nested-cf-bin-only") {
		const cfDir = join(cwd, "node_modules", "cf");
		await writeFile(
			join(cfDir, "package.json"),
			JSON.stringify({
				name: "cf",
				type: "module",
				bin: { cf: "./bin.mjs" },
				exports: { "./config": { import: "./config.mjs" } },
			}),
		);
	} else if (packageLayout === "nested-vite-plugin") {
		const astroCfDir = join(cwd, "node_modules", "@astrojs", "cloudflare");
		const vitePluginDir = join(astroCfDir, "node_modules", "@cloudflare", "vite-plugin");
		await writeFile(
			join(astroCfDir, "package.json"),
			JSON.stringify({ name: "@astrojs/cloudflare", type: "module", main: "./index.mjs" }),
		);
		await writeFile(join(astroCfDir, "index.mjs"), "export {};\n");
		await writeFile(
			join(vitePluginDir, "package.json"),
			JSON.stringify({ name: "@cloudflare/vite-plugin", type: "module", main: "./index.mjs" }),
		);
		await writeFile(join(vitePluginDir, "index.mjs"), "export {};\n");
	}
	await writeFile(
		join(targetDir, "package.json"),
		JSON.stringify({
			name: "@cloudflare/config",
			type: "module",
			exports: { ".": { import: "./index.mjs" } },
		}),
	);
	await writeFile(
		join(targetDir, "index.mjs"),
		`import { readFile } from "node:fs/promises";
export async function loadAndParseConfig(configPath, ctx) {
	const source = await readFile(configPath, "utf8");
	const config = JSON.parse(source);
	if (config.__throw) throw new Error(config.__throw);
	const triggers = config.__modeTriggers ? config.__modeTriggers[ctx.mode] : config.triggers;
	return { config: { ...config, triggers, __mode: ctx.mode } };
}
export function convertToWranglerConfig(config) {
	return config;
}
`,
	);
	return cwd;
}

describe("doctor scheduler wiring", () => {
	it("does not require Cloudflare scheduler wiring for a Node site", async () => {
		const cwd = await mkdtemp(join(tmpdir(), "emdash-doctor-node-"));
		temporaryDirectories.push(cwd);

		await expect(checkSchedulerWiring(cwd)).resolves.toEqual([]);
	});

	it("fails when a Cron Trigger points at a Worker without scheduled maintenance", async () => {
		const cwd = await createSite(
			`{
				"main": "./src/worker.ts",
				"triggers": { "crons": ["* * * * *"] },
			}`,
			`import handler from "@astrojs/cloudflare/entrypoints/server";
			export default handler;`,
		);

		const results = await checkSchedulerWiring(cwd);

		expect(results).toEqual([
			expect.objectContaining({
				name: "scheduler handler",
				status: "fail",
			}),
		]);
		expect(results[0]!.message).toContain("Cron Trigger is configured");
		expect(results[0]!.message).toContain(
			'export { EmDashWorker as default, EmDashRoom, EmDashRoomSite, PluginBridge } from "@emdash-cms/cloudflare/worker";',
		);
	});

	it("fails when an EmDash Worker has no Cron Trigger", async () => {
		const cwd = await createSite(
			`{
				// The Worker entry is wired, but scheduling is not.
				"main": "./src/worker.ts",
			}`,
			`export { default, PluginBridge } from "@emdash-cms/cloudflare/worker";`,
		);

		const results = await checkSchedulerWiring(cwd);

		expect(results).toEqual([
			expect.objectContaining({
				name: "scheduler trigger",
				status: "fail",
			}),
		]);
		expect(results[0]!.message).toContain("scheduled() handler is exported");
		expect(results[0]!.message).toContain('"crons": ["* * * * *"]');
	});

	it("passes for a Worker with both scheduler pieces", async () => {
		const cwd = await createSite(
			`{
				"main": "./src/worker.ts",
				"triggers": {
					"crons": ["* * * * *"],
				},
			}`,
			`export { default, PluginBridge } from "@emdash-cms/cloudflare/worker";`,
		);

		await expect(checkSchedulerWiring(cwd)).resolves.toEqual([
			expect.objectContaining({
				name: "scheduler wiring",
				status: "pass",
			}),
		]);
	});

	it.each([
		`export { default } from "@emdash-cms/cloudflare/worker";`,
		`export { default, EmDashRoom, EmDashRoomSite, PluginBridge } from "@emdash-cms/cloudflare/worker";`,
		`import handler, { createScheduledHandler } from "@emdash-cms/cloudflare/worker";
		export default { ...handler, scheduled: createScheduledHandler() };`,
	])("adds a Workers Cache migration hint for legacy wiring: %s", async (source) => {
		const cwd = await createSite(
			`{ "main": "./src/worker.ts", "triggers": { "crons": ["* * * * *"] } }`,
			source,
		);

		const results = await checkSchedulerWiring(cwd);

		expect(results).toEqual([
			expect.objectContaining({ name: "scheduler wiring", status: "pass" }),
		]);
		expect(results[0]!.message).toContain("for scheduled Workers Cache purges");
		expect(results[0]!.message).toContain("EmDashWorker as default");
		expect(results[0]!.message).toContain("EmDashRoom, EmDashRoomSite, PluginBridge");
		expect(results[0]!.message).toContain("keep existing named exports");
		expect(results[0]!.message).toContain("invalidateViaDefaultEntrypoint: true");
	});

	it("accepts an EmDashWorker subclass as the default export", async () => {
		const cwd = await createSite(
			`{
				"main": "./src/worker.ts",
				"triggers": { "crons": ["* * * * *"] },
			}`,
			`import { EmDashWorker, PluginBridge } from "@emdash-cms/cloudflare/worker";
			export { PluginBridge };
			export default class extends EmDashWorker {}`,
		);

		await expect(checkSchedulerWiring(cwd)).resolves.toEqual([
			expect.objectContaining({
				name: "scheduler wiring",
				status: "pass",
				message: expect.not.stringContaining("for scheduled Workers Cache purges"),
			}),
		]);
	});

	it("accepts the direct EmDashWorker default re-export", async () => {
		const cwd = await createSite(
			`{
				"main": "./src/worker.ts",
				"triggers": { "crons": ["* * * * *"] },
			}`,
			`export {
				EmDashWorker as default,
				PluginBridge,
			} from "@emdash-cms/cloudflare/worker";`,
		);

		await expect(checkSchedulerWiring(cwd)).resolves.toEqual([
			expect.objectContaining({
				name: "scheduler wiring",
				status: "pass",
				message: expect.not.stringContaining("for scheduled Workers Cache purges"),
			}),
		]);
	});

	it.each([
		["", true],
		["{ invalidateViaDefaultEntrypoint: false }", true],
		["{ invalidateViaDefaultEntrypoint: true }", false],
	])("checks RPC invalidation in custom scheduled overrides: %s", async (options, needsHint) => {
		const cwd = await createSite(
			`{ "main": "./src/worker.ts", "triggers": { "crons": ["* * * * *"] } }`,
			`import { EmDashWorker, createScheduledHandler } from "@emdash-cms/cloudflare/worker";
			export default class extends EmDashWorker {
				scheduled(controller) {
					return createScheduledHandler(${options})(controller, this.env, this.ctx);
				}
			}`,
		);

		const results = await checkSchedulerWiring(cwd);

		expect(results[0]!.status).toBe("pass");
		expect(results[0]!.message.includes("for scheduled Workers Cache purges")).toBe(needsHint);
	});

	it("accepts the legacy object-style custom Worker form", async () => {
		const cwd = await createSite(
			`{
				"main": "./src/worker.ts",
				"triggers": { "crons": ["* * * * *", "*/2 * * * *"] },
			}`,
			`import handler, { createScheduledHandler, PluginBridge } from "@emdash-cms/cloudflare/worker";
			export { PluginBridge };
			export default { ...handler, scheduled: createScheduledHandler() };`,
		);

		await expect(checkSchedulerWiring(cwd)).resolves.toEqual([
			expect.objectContaining({ status: "pass" }),
		]);
	});

	it("supports Wrangler TOML configurations", async () => {
		const cwd = await createSite(
			`main = "./src/worker.ts"

			[triggers]
			crons = ["* * * * *"]`,
			`export { default, PluginBridge } from "@emdash-cms/cloudflare/worker";`,
			"wrangler.toml",
		);

		await expect(checkSchedulerWiring(cwd)).resolves.toEqual([
			expect.objectContaining({ name: "scheduler wiring", status: "pass" }),
		]);
	});

	it("provides a TOML Cron Trigger fix for a TOML Worker configuration", async () => {
		const cwd = await createSite(
			`main = "./src/worker.ts"`,
			`export { default, PluginBridge } from "@emdash-cms/cloudflare/worker";`,
			"wrangler.toml",
		);

		const [result] = await checkSchedulerWiring(cwd);

		expect(result).toMatchObject({ name: "scheduler trigger", status: "fail" });
		expect(result!.message).toContain('[triggers]\ncrons = ["* * * * *"]');
		expect(result!.message).not.toContain('"triggers":');
	});

	it("does not treat an unrelated Worker without scheduler pieces as broken wiring", async () => {
		const cwd = await createSite(
			`{ "main": "./src/worker.ts" }`,
			`import handler from "@astrojs/cloudflare/entrypoints/server";
			export default handler;`,
		);

		await expect(checkSchedulerWiring(cwd)).resolves.toEqual([]);
	});

	it("keeps database checks additive for a Cloudflare deployment", async () => {
		const cwd = await createSite(
			`{
				"main": "./src/worker.ts",
				"d1_databases": [{ "binding": "DB", "database_name": "site" }],
				"triggers": { "crons": ["* * * * *"] },
			}`,
			`export { default, PluginBridge } from "@emdash-cms/cloudflare/worker";`,
		);

		const results = await checkDoctor(cwd, join(cwd, "data.db"));

		expect(results).toContainEqual(expect.objectContaining({ name: "database", status: "fail" }));
		expect(results).toContainEqual(
			expect.objectContaining({ name: "scheduler wiring", status: "pass" }),
		);
	});

	it("keeps the local database check for a Node deployment", async () => {
		const cwd = await mkdtemp(join(tmpdir(), "emdash-doctor-node-"));
		temporaryDirectories.push(cwd);

		const results = await checkDoctor(cwd, join(cwd, "missing.db"));

		expect(results).toContainEqual(expect.objectContaining({ name: "database", status: "fail" }));
	});

	it("reports invalid Wrangler JSONC with a source location", async () => {
		const cwd = await createSite(
			`{
				"main": "./src/worker.ts",
				"triggers": { "crons": ["* * * * *"]
				BROKEN
			}`,
			`export { default, PluginBridge } from "@emdash-cms/cloudflare/worker";`,
		);

		const [result] = await checkSchedulerWiring(cwd);

		expect(result).toMatchObject({ name: "scheduler config", status: "fail" });
		expect(result!.message).toMatch(/line \d+, column \d+/);
	});

	it("reports a missing Worker main entry", async () => {
		const cwd = await createSite(`{ "triggers": { "crons": ["* * * * *"] } }`, null);

		const [result] = await checkSchedulerWiring(cwd);

		expect(result).toMatchObject({ name: "scheduler handler", status: "fail" });
		expect(result!.message).toContain('add "main": "./src/worker.ts"');
	});

	it("provides a TOML main entry fix for a TOML configuration", async () => {
		const cwd = await createSite(`[triggers]\ncrons = ["* * * * *"]`, null, "wrangler.toml");

		const [result] = await checkSchedulerWiring(cwd);

		expect(result!.message).toContain('add main = "./src/worker.ts"');
		expect(result!.message).not.toContain('"main":');
	});

	it("reports a missing Worker entry file", async () => {
		const cwd = await createSite(
			`{ "main": "./src/worker.ts", "triggers": { "crons": ["* * * * *"] } }`,
			null,
		);

		const [result] = await checkSchedulerWiring(cwd);

		expect(result!.message).toContain("Worker entry not found");
	});

	it("distinguishes unreadable Worker entries from missing files", async () => {
		const cwd = await createSite(
			`{ "main": "./src", "triggers": { "crons": ["* * * * *"] } }`,
			`export default {};`,
		);

		const [result] = await checkSchedulerWiring(cwd);

		expect(result!.message).toContain("could not read Worker entry");
		expect(result!.message).not.toContain("not found");
	});

	it("passes for a cloudflare.config.ts site with mode-gated production triggers", async () => {
		const cwd = await createCloudflareConfigSite(
			JSON.stringify({
				main: "./src/worker.ts",
				__modeTriggers: {
					production: { crons: ["* * * * *"] },
					staging: { crons: ["*/5 * * * *"] },
				},
			}),
			`export { EmDashWorker as default, PluginBridge } from "@emdash-cms/cloudflare/worker";`,
		);

		const results = await checkSchedulerWiring(cwd);

		expect(results).toEqual([
			{
				name: "scheduler wiring",
				status: "pass",
				message: "Cron Trigger and scheduled() handler found (src/worker.ts)",
			},
		]);

		const stagingResults = await checkSchedulerWiring(cwd, { cloudflareMode: "staging" });
		expect(stagingResults).toEqual([
			{
				name: "scheduler wiring",
				status: "pass",
				message: "Cron Trigger and scheduled() handler found (src/worker.ts)",
			},
		]);

		const devResults = await checkSchedulerWiring(cwd, { cloudflareMode: "development" });
		expect(devResults).toHaveLength(1);
		expect(devResults[0]).toMatchObject({ name: "scheduler trigger", status: "fail" });
	});

	it("resolves @cloudflare/config nested under @astrojs/cloudflare and @cloudflare/vite-plugin", async () => {
		const cwd = await createCloudflareConfigSite(
			JSON.stringify({
				main: "./src/worker.ts",
				triggers: { crons: ["* * * * *"] },
			}),
			`export { EmDashWorker as default, PluginBridge } from "@emdash-cms/cloudflare/worker";`,
			"cloudflare.config.ts",
			"nested-vite-plugin",
		);

		await expect(checkSchedulerWiring(cwd)).resolves.toEqual([
			expect.objectContaining({ name: "scheduler wiring", status: "pass" }),
		]);
	});

	it("resolves @cloudflare/config nested under cf without a root package export", async () => {
		const cwd = await createCloudflareConfigSite(
			JSON.stringify({
				main: "./src/worker.ts",
				triggers: { crons: ["* * * * *"] },
			}),
			`export { EmDashWorker as default, PluginBridge } from "@emdash-cms/cloudflare/worker";`,
			"cloudflare.config.ts",
			"nested-cf-bin-only",
		);

		await expect(checkSchedulerWiring(cwd)).resolves.toEqual([
			expect.objectContaining({ name: "scheduler wiring", status: "pass" }),
		]);
	});

	it("prefers project-local nested @cloudflare/config over a parent directory copy even when cf lacks its own copy", async () => {
		const monorepoRoot = await mkdtemp(join(tmpdir(), "emdash-doctor-monorepo-"));
		temporaryDirectories.push(monorepoRoot);
		const parentConfigPkg = join(monorepoRoot, "node_modules", "@cloudflare", "config");
		await mkdir(parentConfigPkg, { recursive: true });
		await writeFile(
			join(parentConfigPkg, "package.json"),
			JSON.stringify({
				name: "@cloudflare/config",
				type: "module",
				exports: { ".": { import: "./index.mjs" } },
			}),
		);
		await writeFile(
			join(parentConfigPkg, "index.mjs"),
			`export async function loadAndParseConfig() { throw new Error("wrong parent copy"); }
export function convertToWranglerConfig(c) { return c; }
`,
		);

		const siteDir = join(monorepoRoot, "apps", "site");
		await mkdir(join(siteDir, "src"), { recursive: true });
		await writeFile(
			join(siteDir, "package.json"),
			JSON.stringify({ name: "site", type: "module" }),
		);
		await writeFile(
			join(siteDir, "cloudflare.config.ts"),
			JSON.stringify({ main: "./src/worker.ts", triggers: { crons: ["* * * * *"] } }),
		);
		await writeFile(
			join(siteDir, "src", "worker.ts"),
			`export { EmDashWorker as default, PluginBridge } from "@emdash-cms/cloudflare/worker";`,
		);
		const cfDir = join(siteDir, "node_modules", "cf");
		await mkdir(cfDir, { recursive: true });
		await writeFile(
			join(cfDir, "package.json"),
			JSON.stringify({ name: "cf", bin: { cf: "./bin.mjs" } }),
		);
		const vitePluginDir = join(siteDir, "node_modules", "@cloudflare", "vite-plugin");
		const nestedConfigPkg = join(vitePluginDir, "node_modules", "@cloudflare", "config");
		await mkdir(nestedConfigPkg, { recursive: true });
		await writeFile(
			join(vitePluginDir, "package.json"),
			JSON.stringify({ name: "@cloudflare/vite-plugin", type: "module" }),
		);
		await writeFile(
			join(nestedConfigPkg, "package.json"),
			JSON.stringify({
				name: "@cloudflare/config",
				type: "module",
				exports: null,
				main: "./index.mjs",
			}),
		);
		await writeFile(
			join(nestedConfigPkg, "index.mjs"),
			`import { readFile } from "node:fs/promises";
export async function loadAndParseConfig(configPath) {
	return { config: JSON.parse(await readFile(configPath, "utf8")) };
}
export function convertToWranglerConfig(c) { return c; }
`,
		);

		await expect(checkSchedulerWiring(siteDir)).resolves.toEqual([
			expect.objectContaining({ name: "scheduler wiring", status: "pass" }),
		]);
	});

	it("does not let cloudflare.config.mjs shadow wrangler.jsonc during auto-detection", async () => {
		const cwd = await createSite(
			`{ "main": "./src/worker.ts", "triggers": { "crons": ["* * * * *"] } }`,
			`export { EmDashWorker as default, PluginBridge } from "@emdash-cms/cloudflare/worker";`,
			"wrangler.jsonc",
		);
		await writeFile(join(cwd, "cloudflare.config.mjs"), "export default {};\n");

		await expect(checkSchedulerWiring(cwd)).resolves.toEqual([
			expect.objectContaining({ name: "scheduler wiring", status: "pass" }),
		]);
	});

	it("provides cloudflare.config.ts trigger and entrypoint fixes without Wrangler syntax", async () => {
		const missingTriggerDir = await createCloudflareConfigSite(
			JSON.stringify({ main: "./src/worker.ts" }),
			`export { EmDashWorker as default, PluginBridge } from "@emdash-cms/cloudflare/worker";`,
		);
		const [triggerResult] = await checkSchedulerWiring(missingTriggerDir);
		expect(triggerResult).toMatchObject({ name: "scheduler trigger", status: "fail" });
		expect(triggerResult!.message).toContain(
			'triggers.scheduled({ schedule: "* * * * *" }) in worker.triggers (from `import { triggers } from "cf/config"`)',
		);
		expect(triggerResult!.message).not.toContain('"crons":');

		const missingEntryDir = await createCloudflareConfigSite(
			JSON.stringify({ triggers: { crons: ["* * * * *"] } }),
			null,
		);
		const [entryResult] = await checkSchedulerWiring(missingEntryDir);
		expect(entryResult).toMatchObject({ name: "scheduler handler", status: "fail" });
		expect(entryResult!.message).toContain('entrypoint: "./src/worker.ts" in worker');
		expect(entryResult!.message).not.toContain('"main":');
	});

	it("fails fast when cloudflareMode is blank", async () => {
		const cwd = await createCloudflareConfigSite(
			JSON.stringify({
				main: "./src/worker.ts",
				triggers: { crons: ["* * * * *"] },
			}),
			`export { EmDashWorker as default, PluginBridge } from "@emdash-cms/cloudflare/worker";`,
		);

		const [result] = await checkSchedulerWiring(cwd, { cloudflareMode: "   " });

		expect(result).toMatchObject({ name: "scheduler config", status: "fail" });
		expect(result!.message).toContain("--cloudflare-mode must not be empty.");
	});

	it("evaluates the real starter-cloudflare template config through @cloudflare/config", async () => {
		const starterDir = resolve(import.meta.dirname, "../../../../../templates/starter-cloudflare");
		const results = await checkSchedulerWiring(starterDir);
		expect(results).toEqual([
			expect.objectContaining({ name: "scheduler wiring", status: "pass" }),
		]);
	});

	it("reports a scheduler config failure when loading cloudflare.config.ts throws", async () => {
		const cwd = await createCloudflareConfigSite(
			JSON.stringify({ __throw: "unexpected syntax error" }),
			null,
		);

		const [result] = await checkSchedulerWiring(cwd);

		expect(result).toMatchObject({ name: "scheduler config", status: "fail" });
		expect(result!.message).toContain("unexpected syntax error");
	});

	it("prefers cloudflare.config.ts when a wrangler file is also present", async () => {
		const cwd = await createCloudflareConfigSite(
			JSON.stringify({
				main: "./src/worker.ts",
				triggers: { crons: ["* * * * *"] },
			}),
			`export { EmDashWorker as default, PluginBridge } from "@emdash-cms/cloudflare/worker";`,
		);
		await writeFile(join(cwd, "wrangler.jsonc"), "{ INVALID JSONC");

		await expect(checkSchedulerWiring(cwd)).resolves.toEqual([
			expect.objectContaining({ name: "scheduler wiring", status: "pass" }),
		]);
	});

	it("reports a clear error when cloudflare.config.ts is present without @cloudflare/config", async () => {
		const cwd = await createSite(
			`export default {};`,
			`export { EmDashWorker as default } from "@emdash-cms/cloudflare/worker";`,
			"cloudflare.config.ts",
		);

		const [result] = await checkSchedulerWiring(cwd);

		expect(result).toMatchObject({ name: "scheduler config", status: "fail" });
		expect(result!.message).toContain("@cloudflare/config");
	});

	it("supports pre-1.0 @cloudflare/config { result: { success, data } } return shape", async () => {
		const cwd = await createSite(
			JSON.stringify({
				main: "./src/worker.ts",
				triggers: { crons: ["* * * * *"] },
			}),
			`export { EmDashWorker as default, PluginBridge } from "@emdash-cms/cloudflare/worker";`,
			"cloudflare.config.ts",
		);
		const pkgDir = join(cwd, "node_modules/@cloudflare/config");
		await mkdir(pkgDir, { recursive: true });
		await writeFile(
			join(pkgDir, "package.json"),
			JSON.stringify({
				name: "@cloudflare/config",
				type: "module",
				exports: { ".": { import: "./index.mjs" } },
			}),
		);
		await writeFile(
			join(pkgDir, "index.mjs"),
			`import { readFile } from "node:fs/promises";
export async function loadAndParseConfig(configPath) {
	const data = JSON.parse(await readFile(configPath, "utf8"));
	return { result: { success: true, data }, dependencies: new Set() };
}
export function convertToWranglerConfig(config) {
	return config;
}
`,
		);

		await expect(checkSchedulerWiring(cwd)).resolves.toEqual([
			expect.objectContaining({ name: "scheduler wiring", status: "pass" }),
		]);
	});

	it("does not escape a pnpm virtual-store cf anchor to a workspace-root @cloudflare/config before checking site-local @cloudflare/vite-plugin", async () => {
		const workspaceRoot = await mkdtemp(join(tmpdir(), "emdash-doctor-pnpm-monorepo-"));
		temporaryDirectories.push(workspaceRoot);
		const siteDir = join(workspaceRoot, "apps/site");
		await mkdir(join(siteDir, "src"), { recursive: true });
		await writeFile(join(siteDir, "cloudflare.config.ts"), JSON.stringify({}));
		await writeFile(
			join(siteDir, "src/worker.ts"),
			`export { EmDashWorker as default, PluginBridge } from "@emdash-cms/cloudflare/worker";`,
		);

		// Hoisted root @cloudflare/config returns no triggers (would fail if chosen).
		const rootConfigDir = join(workspaceRoot, "node_modules/@cloudflare/config");
		await mkdir(rootConfigDir, { recursive: true });
		await writeFile(
			join(rootConfigDir, "package.json"),
			JSON.stringify({
				name: "@cloudflare/config",
				type: "module",
				exports: { ".": { import: "./index.mjs" } },
			}),
		);
		await writeFile(
			join(rootConfigDir, "index.mjs"),
			`export async function loadAndParseConfig() {
	return { config: { main: "./src/worker.ts" } };
}
export function convertToWranglerConfig(config) {
	return config;
}
`,
		);

		// pnpm virtual-store `cf` package with NO sibling @cloudflare/config in its .pnpm entry.
		const pnpmCfDir = join(workspaceRoot, "node_modules/.pnpm/cf@1.0.0/node_modules/cf");
		await mkdir(pnpmCfDir, { recursive: true });
		await writeFile(
			join(pnpmCfDir, "package.json"),
			JSON.stringify({ name: "cf", bin: { cf: "./cli.js" } }),
		);
		await mkdir(join(siteDir, "node_modules/@cloudflare"), { recursive: true });
		await symlink(pnpmCfDir, join(siteDir, "node_modules/cf"), "dir");

		// Site-local @cloudflare/vite-plugin in pnpm virtual store WITH its own sibling @cloudflare/config.
		const pnpmViteEntry = join(
			workspaceRoot,
			"node_modules/.pnpm/@cloudflare+vite-plugin@2.0.0/node_modules",
		);
		const pnpmVitePluginDir = join(pnpmViteEntry, "@cloudflare/vite-plugin");
		const pnpmViteConfigDir = join(pnpmViteEntry, "@cloudflare/config");
		await mkdir(pnpmVitePluginDir, { recursive: true });
		await mkdir(pnpmViteConfigDir, { recursive: true });
		await writeFile(
			join(pnpmVitePluginDir, "package.json"),
			JSON.stringify({ name: "@cloudflare/vite-plugin", type: "module" }),
		);
		await writeFile(
			join(pnpmViteConfigDir, "package.json"),
			JSON.stringify({
				name: "@cloudflare/config",
				type: "module",
				exports: { ".": { import: "./index.mjs" } },
			}),
		);
		await writeFile(
			join(pnpmViteConfigDir, "index.mjs"),
			`export async function loadAndParseConfig() {
	return { config: { main: "./src/worker.ts", triggers: { crons: ["* * * * *"] } } };
}
export function convertToWranglerConfig(config) {
	return config;
}
`,
		);
		await symlink(pnpmVitePluginDir, join(siteDir, "node_modules/@cloudflare/vite-plugin"), "dir");

		await expect(checkSchedulerWiring(siteDir)).resolves.toEqual([
			expect.objectContaining({ name: "scheduler wiring", status: "pass" }),
		]);
	});

	it("skips scheduler checks for cloudflare.config.ts when neither entrypoint nor Cron Trigger is configured", async () => {
		const cwd = await createCloudflareConfigSite(JSON.stringify({}), null);

		await expect(checkSchedulerWiring(cwd)).resolves.toEqual([]);
	});

	it("prefers @astrojs/cloudflare's @cloudflare/config over an older cf install", async () => {
		const cwd = await createSite(
			JSON.stringify({}),
			`export { EmDashWorker as default, PluginBridge } from "@emdash-cms/cloudflare/worker";`,
			"cloudflare.config.ts",
		);
		const cfConfigDir = join(cwd, "node_modules/cf/node_modules/@cloudflare/config");
		await mkdir(cfConfigDir, { recursive: true });
		await writeFile(join(cwd, "node_modules/cf/package.json"), JSON.stringify({ name: "cf" }));
		await writeFile(
			join(cfConfigDir, "package.json"),
			JSON.stringify({
				name: "@cloudflare/config",
				type: "module",
				exports: { ".": { import: "./index.mjs" } },
			}),
		);
		await writeFile(
			join(cfConfigDir, "index.mjs"),
			`export async function loadAndParseConfig() {
	throw new Error("stale cf parser selected");
}
export function convertToWranglerConfig(config) {
	return config;
}
`,
		);

		const astroViteConfigDir = join(
			cwd,
			"node_modules/@astrojs/cloudflare/node_modules/@cloudflare/vite-plugin/node_modules/@cloudflare/config",
		);
		await mkdir(astroViteConfigDir, { recursive: true });
		await writeFile(
			join(cwd, "node_modules/@astrojs/cloudflare/package.json"),
			JSON.stringify({ name: "@astrojs/cloudflare" }),
		);
		await writeFile(
			join(
				cwd,
				"node_modules/@astrojs/cloudflare/node_modules/@cloudflare/vite-plugin/package.json",
			),
			JSON.stringify({ name: "@cloudflare/vite-plugin" }),
		);
		await writeFile(
			join(astroViteConfigDir, "package.json"),
			JSON.stringify({
				name: "@cloudflare/config",
				type: "module",
				exports: { ".": { import: "./index.mjs" } },
			}),
		);
		await writeFile(
			join(astroViteConfigDir, "index.mjs"),
			`export async function loadAndParseConfig() {
	return { config: { main: "./src/worker.ts", triggers: { crons: ["* * * * *"] } } };
}
export function convertToWranglerConfig(config) {
	return config;
}
`,
		);

		await expect(checkSchedulerWiring(cwd)).resolves.toEqual([
			expect.objectContaining({ name: "scheduler wiring", status: "pass" }),
		]);
	});

	it("prefers hoisted @astrojs/cloudflare's @cloudflare/config over a site-local cf install", async () => {
		const workspaceRoot = await mkdtemp(join(tmpdir(), "emdash-doctor-mixed-workspace-"));
		temporaryDirectories.push(workspaceRoot);
		const siteDir = join(workspaceRoot, "apps/site");
		await mkdir(join(siteDir, "src"), { recursive: true });
		await writeFile(join(siteDir, "cloudflare.config.ts"), JSON.stringify({}));
		await writeFile(
			join(siteDir, "src/worker.ts"),
			`export { EmDashWorker as default, PluginBridge } from "@emdash-cms/cloudflare/worker";`,
		);

		const cfConfigDir = join(siteDir, "node_modules/cf/node_modules/@cloudflare/config");
		await mkdir(cfConfigDir, { recursive: true });
		await writeFile(join(siteDir, "node_modules/cf/package.json"), JSON.stringify({ name: "cf" }));
		await writeFile(
			join(cfConfigDir, "package.json"),
			JSON.stringify({
				name: "@cloudflare/config",
				type: "module",
				exports: { ".": { import: "./index.mjs" } },
			}),
		);
		await writeFile(
			join(cfConfigDir, "index.mjs"),
			`export async function loadAndParseConfig() {
	throw new Error("stale local cf parser selected");
}
export function convertToWranglerConfig(config) {
	return config;
}
`,
		);

		const astroViteConfigDir = join(
			workspaceRoot,
			"node_modules/@astrojs/cloudflare/node_modules/@cloudflare/vite-plugin/node_modules/@cloudflare/config",
		);
		await mkdir(astroViteConfigDir, { recursive: true });
		await writeFile(
			join(workspaceRoot, "node_modules/@astrojs/cloudflare/package.json"),
			JSON.stringify({ name: "@astrojs/cloudflare" }),
		);
		await writeFile(
			join(
				workspaceRoot,
				"node_modules/@astrojs/cloudflare/node_modules/@cloudflare/vite-plugin/package.json",
			),
			JSON.stringify({ name: "@cloudflare/vite-plugin" }),
		);
		await writeFile(
			join(astroViteConfigDir, "package.json"),
			JSON.stringify({
				name: "@cloudflare/config",
				type: "module",
				exports: { ".": { import: "./index.mjs" } },
			}),
		);
		await writeFile(
			join(astroViteConfigDir, "index.mjs"),
			`export async function loadAndParseConfig() {
	return { config: { main: "./src/worker.ts", triggers: { crons: ["* * * * *"] } } };
}
export function convertToWranglerConfig(config) {
	return config;
}
`,
		);

		await expect(checkSchedulerWiring(siteDir)).resolves.toEqual([
			expect.objectContaining({ name: "scheduler wiring", status: "pass" }),
		]);
	});

	it("skips scheduler checks for a package-specifier entrypoint when no Cron Trigger is configured, and explains the fix when a Cron Trigger is present", async () => {
		const noCronDir = await createCloudflareConfigSite(
			JSON.stringify({ main: "@astrojs/cloudflare/entrypoints/server" }),
			null,
		);
		await expect(checkSchedulerWiring(noCronDir)).resolves.toEqual([]);

		const withCronDir = await createCloudflareConfigSite(
			JSON.stringify({
				main: "@astrojs/cloudflare/entrypoints/server",
				triggers: { crons: ["* * * * *"] },
			}),
			null,
		);
		const [result] = await checkSchedulerWiring(withCronDir);
		expect(result).toMatchObject({ name: "scheduler handler", status: "fail" });
		expect(result!.message).toContain("@astrojs/cloudflare/entrypoints/server");
		expect(result!.message).not.toContain("Worker entry not found");
		expect(result!.message).toContain('entrypoint: "./src/worker.ts" in worker');
	});
});
