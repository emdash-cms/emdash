import { existsSync, readdirSync, readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { bindings } from "cf/config";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { siteWorkerConfig } from "../../src/fleet/build-output.js";
import {
	readCloudflareConfig,
	siteCloudflareConfig,
	workerConfigDifference,
} from "../../src/fleet/cloudflare-config.js";
import type { StorageBinding } from "../../src/fleet/deploy-config.js";
import { evaluateCloudflareConfig } from "./cloudflare-config-fixture.js";

const FILE = "cloudflare.config.ts";
const TEMPLATES = fileURLToPath(new URL("../../../../templates", import.meta.url));
const DATABASE_ID = "5d6a8f0c-2b1e-4c3d-9a7f-0e1d2c3b4a59";
const SESSION_ID = "0f2ac74b498b48028cb68387c421e279";
const CACHE_ID = "7c1e5a9d3b2f4e6a8c0d1f2e3a4b5c6d";

const RESOURCES: Record<string, { name: string; id?: string }> = {
	DB: { name: "emdash-bakery", id: DATABASE_ID },
	MEDIA: { name: "emdash-bakery-media" },
	SESSION: { name: "emdash-bakery-session", id: SESSION_ID },
	CACHE: { name: "emdash-bakery-cache", id: CACHE_ID },
};

function input(customDomain?: string) {
	return {
		file: FILE,
		workerName: "emdash-bakery",
		sessionBinding: "SESSION",
		resource: ({ binding }: StorageBinding) => RESOURCES[binding],
		...(customDomain ? { customDomain } : {}),
	};
}

function config(worker: string, imports = "bindings, defineConfig, triggers"): string {
	return `import { ${imports} } from "cf/config";\n\nexport default defineConfig({\n\tworker: {\n${worker}\n\t},\n});\n`;
}

function failure(text: string): string {
	try {
		siteCloudflareConfig(text, input());
	} catch (error) {
		if (error instanceof Error && "code" in error && error.code === "BUILD_INVALID") {
			return error.message;
		}
		throw error;
	}
	throw new Error("expected the edit to be refused");
}

describe("a site's cloudflare.config.ts", () => {
	let dir: string;

	beforeAll(async () => {
		dir = await mkdtemp(join(tmpdir(), "emdash-fleet-cloudflare-config-"));
	});

	afterAll(async () => {
		await rm(dir, { recursive: true, force: true });
	});

	const templates = readdirSync(TEMPLATES).filter((name) =>
		existsSync(join(TEMPLATES, name, FILE)),
	);

	it("finds the repository's Cloudflare templates", () => {
		expect(templates).toContain("starter-cloudflare");
	});

	it.each(templates)(
		"writes the site into the %s template so that the file resolves to the site's resources",
		async (template) => {
			const text = readFileSync(join(TEMPLATES, template, FILE), "utf8");
			const before = await evaluateCloudflareConfig(text, dir);

			const next = siteCloudflareConfig(text, input());

			const after = await evaluateCloudflareConfig(next, dir);
			expect(after.worker).toEqual({
				...before.worker,
				name: "emdash-bakery",
				workersDev: false,
				previewUrls: false,
				env: {
					...before.worker.env,
					DB: { type: "d1", id: DATABASE_ID, name: "emdash-bakery" },
					MEDIA: { type: "r2", name: "emdash-bakery-media" },
					EMDASH_ROOMS: { ...before.worker.env.EMDASH_ROOMS, worker: "emdash-bakery" },
					SESSION: { type: "kv", id: SESSION_ID },
					CF_VERSION_METADATA: { type: "version-metadata" },
				},
			});
			// What the provider writes for a deploy of the same build changes nothing more.
			const deployed = siteWorkerConfig(after.worker, input());
			expect(workerConfigDifference(after.worker, deployed)).toBeUndefined();
			expect(siteCloudflareConfig(next, input())).toBe(next);
		},
	);

	it("keeps every line it doesn't write, comments included", () => {
		const text = readFileSync(join(TEMPLATES, "starter-cloudflare", FILE), "utf8");

		const next = siteCloudflareConfig(text, input());

		const kept = new Set(next.split("\n"));
		const lost = text.split("\n").filter((line) => !kept.has(line));
		expect(lost).toEqual([
			'\t\tname: "my-emdash-site",',
			'\t\t\t\tname: "my-emdash-site",',
			'\t\t\t\tname: "my-emdash-media",',
			'\t\t\t\tworker: "my-emdash-site",',
		]);
		expect(next).toContain("// LOADER: bindings.workerLoader(),");
	});

	it("writes into a config on few lines, in the file's own quotes", () => {
		const text = [
			"import { bindings, defineConfig, triggers as on } from 'cf/config';",
			"",
			"export default defineConfig({",
			"\taccountId: '0000000000000000000000000000beef',",
			"\tworker: {",
			"\t\tname: 'template', workersDev: true,",
			"\t\tdomains: ['www.template.example.com'],",
			"\t\ttriggers: [on.fetch({ pattern: 'template.example.com/*' }), on.queue({ queue: 'jobs' })],",
			"\t\tenv: { DB: bindings.d1(), CACHE: bindings.kv({ id: 'template-cache' }), DEPLOY: bindings.versionMetadata() }",
			"\t},",
			"});",
			"",
		].join("\n");

		const next = siteCloudflareConfig(text, input("bakery.example.com"));

		expect(next).toBe(
			[
				"import { bindings, defineConfig, triggers as on } from 'cf/config';",
				"",
				"export default defineConfig({",
				"\tworker: {",
				"\t\tname: 'emdash-bakery', workersDev: false,",
				"\t\tdomains: ['bakery.example.com'],",
				"\t\ttriggers: [on.queue({ queue: 'jobs' }), on.scheduled({ schedule: '* * * * *' })],",
				`\t\tenv: { DB: bindings.d1({ id: '${DATABASE_ID}', name: 'emdash-bakery' }), CACHE: bindings.kv({ id: '${CACHE_ID}' }), CF_VERSION_METADATA: bindings.versionMetadata(), SESSION: bindings.kv({ id: '${SESSION_ID}' }) },`,
				"\t\tpreviewUrls: false,",
				"\t},",
				"});",
				"",
			].join("\n"),
		);
	});

	it("keeps a comment at the end of a line on that line, and removes it with its entry", () => {
		const text = [
			'import { bindings, defineConfig } from "cf/config";',
			"",
			"export default defineConfig({",
			'\taccountId: "0000000000000000000000000000beef", // the template\'s account',
			"\tworker: {",
			'\t\tname: "template", // the Worker',
			"\t\tenv: {",
			'\t\t\tDB: bindings.d1({ name: "template" }), // the database',
			"\t\t},",
			"\t},",
			"});",
			"",
		].join("\n");

		const next = siteCloudflareConfig(text, input());

		expect(next).toBe(
			[
				'import { bindings, defineConfig, triggers } from "cf/config";',
				"",
				"export default defineConfig({",
				"\tworker: {",
				'\t\tname: "emdash-bakery", // the Worker',
				"\t\tenv: {",
				`\t\t\tDB: bindings.d1({ name: "emdash-bakery", id: "${DATABASE_ID}" }), // the database`,
				`\t\t\tSESSION: bindings.kv({ id: "${SESSION_ID}" }),`,
				"\t\t\tCF_VERSION_METADATA: bindings.versionMetadata(),",
				"\t\t},",
				'\t\ttriggers: [triggers.scheduled({ schedule: "* * * * *" })],',
				"\t\tworkersDev: false,",
				"\t\tpreviewUrls: false,",
				"\t},",
				"});",
				"",
			].join("\n"),
		);
	});

	it("resolves to the same Worker as the provider's own rewrite of the build", async () => {
		const text = config(
			[
				'\t\tname: "template",',
				'\t\ttriggers: [triggers.fetch({ pattern: "template.example.com/*" })],',
				"\t\tenv: {",
				'\t\t\tDB: bindings.d1({ name: "template", jurisdiction: "eu" }),',
				'\t\t\tFLAGS: bindings.kv({ id: "shared-flags" }),',
				'\t\t\tROOMS: bindings.durableObject({ worker: "template", exportName: "Room" }),',
				'\t\t\tOTHER: bindings.durableObject({ worker: "another-worker", exportName: "Other" }),',
				"\t\t\tOFF: false,",
				"\t\t},",
			].join("\n"),
		);
		const shared = input("bakery.example.com");

		const next = siteCloudflareConfig(text, shared);

		const { worker } = await evaluateCloudflareConfig(next, dir);
		expect(worker.env.DB).toEqual({
			type: "d1",
			id: DATABASE_ID,
			name: "emdash-bakery",
			jurisdiction: "eu",
		});
		expect(worker.env.FLAGS).toEqual({ type: "kv", id: "shared-flags" });
		expect(worker.env.ROOMS.worker).toBe("emdash-bakery");
		expect(worker.env.OTHER.worker).toBe("another-worker");
		expect(worker.domains).toEqual(["bakery.example.com"]);
		expect(workerConfigDifference(worker, siteWorkerConfig(worker, shared))).toBeUndefined();
	});

	it("adds the custom domain once it is attached, and takes it out again", () => {
		const text = readFileSync(join(TEMPLATES, "starter-cloudflare", FILE), "utf8");
		const without = siteCloudflareConfig(text, input());

		const attached = siteCloudflareConfig(without, input("bakery.example.com"));

		expect(attached.split("\n").filter((line) => !without.includes(line))).toEqual([
			'\t\tdomains: ["bakery.example.com"],',
		]);
		expect(siteCloudflareConfig(attached, input())).toBe(without);
	});

	it("imports a helper the file doesn't import yet", async () => {
		const text = config('\t\tname: "template",\n\t\tenv: {},', "defineConfig");

		const next = siteCloudflareConfig(text, input());

		expect(next).toContain('import { defineConfig, bindings, triggers } from "cf/config";');
		const { worker } = await evaluateCloudflareConfig(next, dir);
		expect(worker.triggers).toEqual([{ type: "scheduled", schedule: "* * * * *" }]);
		expect(worker.env.SESSION).toEqual({ type: "kv", id: SESSION_ID });
	});

	it("leaves a binding it doesn't write as it is, whatever the helper is given", async () => {
		const text = [
			'import { bindings, defineConfig, triggers } from "cf/config";',
			"",
			'const origin = "https://api.example.com";',
			"",
			"export default defineConfig({",
			"\tworker: {",
			'\t\tname: "template",',
			"\t\tenv: {",
			"\t\t\tDB: bindings.d1(/* the (own) database */),",
			"\t\t\tAPI_ORIGIN: bindings.text(origin),",
			"\t\t\tFLAGS: bindings.json({ beta: true }),",
			"\t\t\tAPI_KEY: bindings.secret(),",
			"\t\t},",
			"\t},",
			"});",
			"",
		].join("\n");

		const next = siteCloudflareConfig(text, input());

		expect(next).toContain("\t\t\tAPI_ORIGIN: bindings.text(origin),\n");
		expect(next).toContain("\t\t\tFLAGS: bindings.json({ beta: true }),\n");
		expect(next).toContain("/* the (own) database */");
		const { worker } = await evaluateCloudflareConfig(next, dir);
		expect(worker.env).toMatchObject({
			DB: { type: "d1", id: DATABASE_ID, name: "emdash-bakery" },
			API_ORIGIN: bindings.text("https://api.example.com"),
			FLAGS: bindings.json({ beta: true }),
			API_KEY: bindings.secret(),
		});
		expect(readCloudflareConfig(text, FILE).env).toMatchObject({
			API_ORIGIN: { type: "text" },
			FLAGS: { type: "json" },
			API_KEY: { type: "secret" },
		});
	});

	it("adds a missing helper to the import that names what it imports", () => {
		const text = `import * as cf from "cf/config";\n${config('\t\tname: "template",\n\t\tenv: {},', "defineConfig")}`;

		const next = siteCloudflareConfig(text, input());

		expect(next).toContain('import * as cf from "cf/config";\n');
		expect(next).toContain('import { defineConfig, bindings, triggers } from "cf/config";');
	});

	it.each([
		[
			"a config that a function returns",
			'import { defineConfig } from "cf/config";\n\nexport default defineConfig(() => ({ worker: {} }));\n',
			"line 3: `defineConfig` has to get the config as an object",
		],
		[
			"a config that is a variable",
			'import { defineConfig } from "cf/config";\n\nconst site = { worker: {} };\nexport default defineConfig(site);\n',
			"line 4: `defineConfig` has to get the config as an object",
		],
		[
			"a default export that isn't defineConfig from cf/config",
			'import { defineConfig } from "./helpers";\n\nexport default defineConfig({ worker: { env: {} } });\n',
			'line 3: The tool edits a config whose default export is `defineConfig({ … })`, with `defineConfig` imported from "cf/config".',
		],
		[
			"a Worker that is a variable",
			'import { defineConfig } from "cf/config";\n\nconst worker = { env: {} };\nexport default defineConfig({ worker });\n',
			"line 4: The tool edits only entries written as `key: value`.",
		],
		[
			"bindings that spread another object",
			config('\t\tname: "template",\n\t\tenv: {\n\t\t\t...shared,\n\t\t},'),
			"line 7: The tool can't edit an object that spreads another one.",
		],
		[
			"a binding that isn't a call of bindings",
			config('\t\tname: "template",\n\t\tenv: {\n\t\t\tDB: database("template"),\n\t\t},'),
			"line 7: The tool can't tell what `DB` binds.",
		],
		[
			"a key that is there twice",
			config('\t\tname: "template",\n\t\tname: "other",\n\t\tenv: {},'),
			"line 6: The key `name` is there twice.",
		],
		[
			"a Worker name that is computed",
			config("\t\tname: process.env.WORKER_NAME,\n\t\tenv: {},"),
			"line 5: `name` is computed, and the tool replaces only a value that's written out in this file.",
		],
		[
			"a database ID that is computed",
			config(
				'\t\tname: "template",\n\t\tenv: {\n\t\t\tDB: bindings.d1({ id: DATABASE_ID }),\n\t\t},',
			),
			"line 7: `id` is computed",
		],
		[
			"a Durable Object binding whose Worker is computed",
			config(
				'\t\tname: "template",\n\t\tenv: {\n\t\t\tROOMS: bindings.durableObject({ worker: NAME, exportName: "Room" }),\n\t\t},',
			),
			"line 7: The tool can't tell which Worker `ROOMS` names.",
		],
		[
			"triggers that aren't a list",
			config('\t\tname: "template",\n\t\ttriggers: schedules(),\n\t\tenv: {},'),
			"line 6: `worker.triggers` has to be written as a list in this file.",
		],
		[
			"a trigger that isn't a call of triggers",
			config('\t\tname: "template",\n\t\ttriggers: [everyMinute],\n\t\tenv: {},'),
			"line 6: The tool can't tell what this trigger is.",
		],
		[
			"another binding under the version metadata's name",
			config(
				'\t\tname: "template",\n\t\tenv: {\n\t\t\tCF_VERSION_METADATA: bindings.kv({ id: "x" }),\n\t\t},',
			),
			"line 7: `CF_VERSION_METADATA` has to be the Worker's version metadata",
		],
		[
			"a shared namespace without an ID",
			config('\t\tname: "template",\n\t\tenv: {\n\t\t\tFLAGS: bindings.kv(),\n\t\t},'),
			"The binding FLAGS has no resource ID. A binding listed in sharedBindings needs its ID in cloudflare.config.ts.",
		],
		[
			"a file that doesn't parse",
			'import { defineConfig } from "cf/config";\n\nexport default defineConfig({ worker: {\n',
			"cloudflare.config.ts in the site's repository isn't a Cloudflare config the tool can read.",
		],
	])("refuses %s", (_what, text, message) => {
		expect(failure(text)).toContain(message);
	});

	it("reads each binding's type as the build names it, for every helper of cf/config", () => {
		const helpers = Object.keys(bindings);
		const text = config(
			`\t\tname: "template",\n\t\tenv: {\n${helpers.map((helper) => `\t\t\t${helper}: bindings.${helper}({}),`).join("\n")}\n\t\t},`,
		);

		const worker = readCloudflareConfig(text, FILE);

		expect(helpers.length).toBeGreaterThan(30);
		expect(worker.env).toEqual(
			Object.fromEntries(
				helpers.map((helper) => {
					const build: (options: object) => { type: string } = Reflect.get(bindings, helper);
					return [helper, { type: build({}).type }];
				}),
			),
		);
	});

	it("reads the Worker's name and the options that name a binding's resource", () => {
		const text = config(
			[
				'\t\tname: "template",',
				"\t\tenv: {",
				'\t\t\tDB: bindings.d1({ id: "one", name: "template" }),',
				'\t\t\tROOMS: bindings.durableObject({ worker: "template", exportName: "Room" }),',
				"\t\t\tOFF: null,",
				"\t\t},",
			].join("\n"),
		);

		expect(readCloudflareConfig(text, FILE)).toEqual({
			name: "template",
			env: {
				DB: { type: "d1", id: "one", name: "template" },
				ROOMS: { type: "durable-object", worker: "template" },
			},
		});
	});
});

describe("the difference between a build's Worker config and the site's", () => {
	const site = {
		name: "emdash-bakery",
		triggers: [{ type: "scheduled", schedule: "* * * * *" }],
		workersDev: false,
		previewUrls: false,
		env: {
			DB: { type: "d1", id: DATABASE_ID, name: "emdash-bakery" },
			CF_VERSION_METADATA: { type: "version-metadata" },
		},
	};

	it("is none when the build has the site's settings, also with more options on a binding", () => {
		const built = {
			...site,
			compatibilityDate: "2026-02-24",
			env: { ...site.env, DB: { ...site.env.DB, jurisdiction: "eu" } },
		};

		expect(workerConfigDifference(built, site)).toBeUndefined();
	});

	it.each([
		[{ name: "template" }, '`name` is "template" in the build, and the site\'s is "emdash-bakery"'],
		[{ workersDev: true }, "`workersDev` is true in the build, and the site's is false"],
		[
			{ domains: ["www.template.example.com"] },
			'`domains` is ["www.template.example.com"] in the build, and the site\'s is not set',
		],
		[
			{ env: { ...site.env, DB: { type: "d1", name: "emdash-bakery" } } },
			`\`env.DB.id\` is not set in the build, and the site's is "${DATABASE_ID}"`,
		],
		[
			{ env: { DB: site.env.DB } },
			'`env.CF_VERSION_METADATA` is not set in the build, and the site\'s is {"type":"version-metadata"}',
		],
		[
			{ env: { ...site.env, DEPLOY: { type: "version-metadata" } } },
			'`env.DEPLOY` is {"type":"version-metadata"} in the build, and the site\'s is not set',
		],
	])("names the first setting that differs: %j", (changed, difference) => {
		expect(workerConfigDifference({ ...site, ...changed }, site)).toBe(difference);
	});
});
