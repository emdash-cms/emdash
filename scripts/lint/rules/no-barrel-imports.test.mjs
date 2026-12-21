import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

const root = resolve(import.meta.dirname, "../../..");
const oxlintCli = join(root, "node_modules/oxlint/bin/oxlint");
const plugin = join(root, "scripts/lint/emdash-plugin.mjs");
const ADMIN_BARREL_MESSAGE_RE = /@emdash-cms\/admin/;

function runOxlint(args, cwd) {
	let output;
	try {
		output = execFileSync(process.execPath, [oxlintCli, ...args], {
			cwd,
			encoding: "utf8",
		});
	} catch (error) {
		output = error.stdout;
	}
	return JSON.parse(output).diagnostics.filter((d) => d.code?.includes("no-barrel-imports"));
}

function lint(source, { filename = "file.ts", checkCoreInternal = false } = {}) {
	const dir = mkdtempSync(join(tmpdir(), "emdash-lint-barrel-"));
	try {
		writeFileSync(
			join(dir, ".oxlintrc.json"),
			JSON.stringify({
				jsPlugins: [plugin],
				categories: {},
				rules: {
					"emdash/no-barrel-imports": ["error", { checkCoreInternal }],
				},
			}),
		);
		writeFileSync(join(dir, filename), source);
		return runOxlint(["-c", join(dir, ".oxlintrc.json"), "-f", "json", dir]);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

await test("flags runtime imports and re-exports from @emdash-cms/admin and locales barrels", () => {
	const cases = [
		'import { AdminApp } from "@emdash-cms/admin";',
		'import { AdminApp } from "@emdash-cms/admin/";',
		'import { AdminApp } from "@emdash-cms/admin/index.js";',
		'import { AdminApp } from "@emdash-cms/admin/index.ts";',
		'import { loadMessages } from "@emdash-cms/admin/locales";',
		'import { loadMessages } from "@emdash-cms/admin/locales/";',
		'import { loadMessages } from "@emdash-cms/admin/locales/index";',
		'import { loadMessages } from "@emdash-cms/admin/locales/index.js";',
		'import { loadMessages } from "@emdash-cms/admin/locales/index.ts";',
		'import { loadMessages } from "@emdash-cms/admin/locales?ssr";',
		'import { type ContentEditorPanelContext } from "@emdash-cms/admin";',
		'import { type Locale, loadMessages } from "@emdash-cms/admin/locales";',
		'import "@emdash-cms/admin";',
		'export { loadMessages } from "@emdash-cms/admin/locales";',
		'export { type Locale } from "@emdash-cms/admin/locales";',
		'export * from "@emdash-cms/admin";',
		'const mod = await import("@emdash-cms/admin/locales");',
		"const mod = await import(`@emdash-cms/admin/locales`);",
	];

	for (const source of cases) {
		const diagnostics = lint(source);
		assert.equal(diagnostics.length, 1, `expected 1 diagnostic for: ${source}`);
	}
});

await test("flags barrel imports in .astro files", () => {
	const source = [
		"---",
		'import { loadMessages } from "@emdash-cms/admin/locales";',
		"void loadMessages;",
		"---",
		"<div>ok</div>",
	].join("\n");

	const diagnostics = lint(source, { filename: "admin.astro" });
	assert.equal(diagnostics.length, 1);
});

await test("allows declaration-level type-only imports from admin barrels and runtime imports from specific subpaths", () => {
	const cases = [
		'import type { ContentEditorPanelContext } from "@emdash-cms/admin";',
		'import type { Locale } from "@emdash-cms/admin/locales";',
		'export type { ContentEditorPanelContext } from "@emdash-cms/admin";',
		'export type * from "@emdash-cms/admin";',
		'export type AdminProps = import("@emdash-cms/admin").AdminProps;',
		'import { loadServerMessages } from "@emdash-cms/admin/locales/server";',
		'import { resolveLocale } from "@emdash-cms/admin/locales/config";',
		'import { AdminApp } from "@emdash-cms/admin/internal/app";',
		'import { getEmDashCollection } from "emdash";',
	];

	for (const source of cases) {
		const diagnostics = lint(source);
		assert.equal(diagnostics.length, 0, `expected 0 diagnostics for: ${source}`);
	}
});

await test("flags emdash self-imports and #api/index.js when checkCoreInternal is enabled", () => {
	const flagged = [
		'import { SchemaRegistry } from "emdash";',
		'import type { Storage } from "emdash";',
		'export * from "emdash";',
		'const mod = await import("emdash");',
		"const mod = await import(`emdash`);",
		'export type S = import("emdash").Storage;',
		'import { handlePluginGet } from "#api/index.js";',
		'import { handlePluginGet } from "#api/index.js?barrel";',
		'import type { ApiResult } from "#api/index.js";',
		'export type R = import("#api/index.js").ApiResult<string>;',
	];

	for (const source of flagged) {
		const diagnostics = lint(source, { checkCoreInternal: true });
		assert.equal(diagnostics.length, 1, `expected 1 diagnostic for: ${source}`);
	}

	const allowed = [
		'import { handlePluginGet } from "#api/handlers/plugins.js";',
		'import { apiError } from "#api/error.js";',
		'import { SchemaRegistry } from "#schema/registry.js";',
	];

	for (const source of allowed) {
		const diagnostics = lint(source, { checkCoreInternal: true });
		assert.equal(diagnostics.length, 0, `expected 0 diagnostics for: ${source}`);
	}
});

await test("enforces core-internal rules inside packages/core/src (including egress and relative api/index) and scopes them out of tests", () => {
	const coreDir = mkdtempSync(join(root, "packages/core/src/egress/.tmp-barrel-test-"));
	const testDir = mkdtempSync(join(root, "packages/core/tests/.tmp-barrel-test-"));
	try {
		const coreTarget = join(coreDir, "sample.ts");
		writeFileSync(
			coreTarget,
			[
				'import { SchemaRegistry } from "emdash";',
				'import { AdminApp } from "@emdash-cms/admin";',
				'import { handlePluginGet } from "../../api/index.js";',
				'import { handlePluginGet as handleWithQuery } from "../../api/index.js?barrel";',
				"void SchemaRegistry;",
				"void AdminApp;",
				"void handlePluginGet;",
				"void handleWithQuery;",
				"",
			].join("\n"),
		);
		const coreDiagnostics = runOxlint(["-f", "json", coreTarget], root);
		assert.equal(coreDiagnostics.length, 4);

		const testTarget = join(testDir, "sample.ts");
		writeFileSync(
			testTarget,
			[
				'import { getEmDashCollection } from "emdash";',
				'import { handlePluginGet } from "../../src/api/index.js";',
				'import { AdminApp } from "@emdash-cms/admin";',
				"void getEmDashCollection;",
				"void handlePluginGet;",
				"void AdminApp;",
				"",
			].join("\n"),
		);
		const testDiagnostics = runOxlint(["-f", "json", testTarget], root);
		assert.equal(testDiagnostics.length, 1);
		assert.match(testDiagnostics[0].message, ADMIN_BARREL_MESSAGE_RE);
	} finally {
		rmSync(coreDir, { recursive: true, force: true });
		rmSync(testDir, { recursive: true, force: true });
	}
});
