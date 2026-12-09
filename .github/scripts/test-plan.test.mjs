import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { createTestPlan, formatGitHubOutput, TEST_LANES } from "./test-plan.mjs";

const REPOSITORY_ROOT = new URL("../../", import.meta.url);
const PACKAGES_OUTSIDE_THE_PACKAGE_JOB = new Map([
	["emdash", "runs in the core test shards"],
	["@emdash-cms/admin", "runs in the browser job"],
	[
		"@emdash-cms/plugins-site",
		"its prebuild cleans and rebuilds workspace packages during the job's own build",
	],
]);

function workspacePackages() {
	const packages = [];
	for (const parent of ["packages/", "packages/plugins/", "apps/"]) {
		for (const entry of readdirSync(new URL(parent, REPOSITORY_ROOT), { withFileTypes: true })) {
			const dir = `${parent}${entry.name}/`;
			const manifestUrl = new URL(`${dir}package.json`, REPOSITORY_ROOT);
			if (!entry.isDirectory() || !existsSync(manifestUrl)) continue;
			const manifest = JSON.parse(readFileSync(manifestUrl, "utf8"));
			packages.push({ dir, name: manifest.name, hasTests: Boolean(manifest.scripts?.test) });
		}
	}
	return packages;
}

describe("test plan", () => {
	it("runs only docs checks for documentation-only changes", () => {
		const plan = createTestPlan(["docs/src/content/docs/guide.mdx", ".changeset/small-fix.md"]);

		assert.equal(plan.docs, true);
		assert.equal(plan.full, false);
		for (const lane of TEST_LANES) assert.equal(plan[lane], false, lane);
	});

	it("checks docs when their content, tooling, or shared build inputs change", () => {
		for (const path of [
			"docs/src/components/Head.astro",
			"docs/README.md",
			"docs/scripts/lib/linkcheck.mjs",
			"docs/package.json",
			"pnpm-lock.yaml",
			"pnpm-workspace.yaml",
			"package.json",
			"patches/astro.patch",
			".github/workflows/ci.yml",
			".github/scripts/test-plan.mjs",
			".github/scripts/test-plan.test.mjs",
		]) {
			assert.equal(createTestPlan([path]).docs, true, path);
		}
	});

	it("checks docs when reference inventory sources change", () => {
		for (const path of [
			"packages/core/src/schema/types.ts",
			"packages/core/src/plugins/types.ts",
			"packages/core/src/astro/integration/runtime.ts",
			"packages/core/src/db/adapters.ts",
			"packages/core/src/astro/storage/adapters.ts",
			"packages/core/src/astro/object-cache/adapters.ts",
			"packages/cloudflare/src/index.ts",
			"packages/core/src/cli/index.ts",
			"packages/core/src/cli/commands/content.ts",
			"templates/blog/src/pages/index.astro",
			"templates/minimal/src/components/Header.astro",
		]) {
			assert.equal(createTestPlan([path]).docs, true, path);
		}
	});

	it("keeps docs selected when reference sources change alongside unclassified files", () => {
		const plan = createTestPlan([
			"future-system/src/index.ts",
			"packages/core/src/plugins/types.ts",
		]);

		assert.equal(plan.full, true);
		assert.equal(plan.docs, true);
	});

	it("skips docs for unrelated code, translations, metadata, and unknown paths", () => {
		for (const path of [
			"packages/core/src/index.ts",
			"packages/core/src/plugins/manager.ts",
			"packages/cloudflare/src/runtime.ts",
			"assets/templates/example.ts",
			"packages/admin/src/components/Editor.tsx",
			"packages/admin/src/locales/ja/messages.po",
			"packages/admin/src/locales/ar/messages.po",
			"CONTRIBUTING.md",
			".changeset/small-fix.md",
			"future-system/src/index.ts",
		]) {
			assert.equal(createTestPlan([path]).docs, false, path);
		}
	});

	it("checks docs when docs and product code change together", () => {
		const plan = createTestPlan(["packages/core/src/index.ts", "docs/src/content/docs/guide.mdx"]);

		assert.equal(plan.docs, true);
		assert.equal(plan.unit, true);
	});

	it("does not run test lanes for issue and Discussion form changes", () => {
		const plan = createTestPlan([
			".github/ISSUE_TEMPLATE/bug_report.yml",
			".github/DISCUSSION_TEMPLATE/ideas.yml",
		]);

		assert.equal(plan.full, false);
		for (const lane of TEST_LANES) assert.equal(plan[lane], false, lane);
	});

	it("identifies proposal-only design changes", () => {
		const design = createTestPlan(["proposals/content-locking.md", "proposals/README.md"]);
		assert.equal(design.design_only, true);

		const mixed = createTestPlan(["proposals/content-locking.md", "packages/core/src/index.ts"]);
		assert.equal(mixed.design_only, false);
	});

	it("selects focused admin UI coverage", () => {
		const plan = createTestPlan(["packages/admin/src/components/Editor.tsx"]);

		assert.equal(plan.unit, false);
		assert.equal(plan.browser, true);
		assert.equal(plan.browser_admin, true);
		assert.equal(plan.browser_release, false);
		assert.equal(plan.e2e_node, true);
		assert.equal(plan.e2e_table, true);
		assert.equal(plan.visual, true);
		assert.equal(plan.e2e_cloudflare, false);
		assert.equal(plan.d1, false);
		assert.equal(plan.hosts, false);
	});

	it("runs no browser coverage for translation catalog changes", () => {
		const plan = createTestPlan([
			"packages/admin/src/locales/de/messages.po",
			".changeset/german-admin-translations.md",
		]);

		for (const lane of TEST_LANES) assert.equal(plan[lane], false, lane);
		assert.equal(plan.browser_admin, false);
	});

	it("runs visual coverage for the Arabic catalog, which the RTL snapshots render", () => {
		const plan = createTestPlan(["packages/admin/src/locales/ar/messages.po"]);

		assert.equal(plan.visual, true);
		assert.equal(plan.browser, false);
		assert.equal(plan.e2e_node, false);
	});

	it("keeps admin UI coverage when a catalog changes alongside admin code", () => {
		const plan = createTestPlan([
			"packages/admin/src/locales/de/messages.po",
			"packages/admin/src/locales/locales.ts",
		]);

		assert.equal(plan.browser_admin, true);
		assert.equal(plan.e2e_node, true);
	});

	it("selects runtime and database boundaries for core changes", () => {
		const plan = createTestPlan(["packages/core/src/database/migrations/020_example.ts"]);

		for (const lane of [
			"unit",
			"smoke",
			"integration",
			"d1",
			"hosts",
			"e2e_node",
			"e2e_cloudflare",
			"query_counts",
		]) {
			assert.equal(plan[lane], true, lane);
		}
		assert.equal(plan.e2e_playground, false);
	});

	it("unions lanes from every changed area", () => {
		const plan = createTestPlan([
			"packages/blocks/src/index.ts",
			"apps/release-service/src/index.ts",
			"e2e/playground/tests/editor.spec.ts",
		]);

		assert.equal(plan.unit, true);
		assert.equal(plan.browser, true);
		assert.equal(plan.preview, true);
		assert.equal(plan.browser_admin, false);
		assert.equal(plan.browser_release, true);
		assert.equal(plan.e2e_playground, true);
		assert.equal(plan.e2e_node, false);
	});

	it("runs the embeds browser suite only for embeds changes", () => {
		const embeds = createTestPlan(["packages/plugins/embeds/src/astro/Gist.astro"]);
		assert.equal(embeds.browser, true);
		assert.equal(embeds.browser_embeds, true);
		assert.equal(embeds.integration, true);

		const forms = createTestPlan(["packages/plugins/forms/src/index.ts"]);
		assert.equal(forms.browser_embeds, false);
	});

	it("runs shared E2E fixture changes against both runtimes", () => {
		const plan = createTestPlan(["e2e/fixtures/admin.ts"]);

		assert.equal(plan.e2e_node, true);
		assert.equal(plan.e2e_cloudflare, true);
		assert.equal(plan.visual, false);
	});

	it("runs cross-browser image coverage for marketplace fixture changes", () => {
		const plan = createTestPlan(["packages/plugins/marketplace-test/src/plugin.ts"]);

		assert.equal(plan.unit, true);
		assert.equal(plan.integration, true);
		assert.equal(plan.e2e_table, true);
		assert.equal(plan.unit_mode, "full");
		assert.equal(plan.full, false);

		const otherFixture = createTestPlan(["packages/plugins/sandboxed-test/src/plugin.ts"]);
		assert.equal(otherFixture.e2e_table, false);
	});

	it("identifies changed package roots for focused unit tests", () => {
		const plan = createTestPlan([
			"packages/marketplace/src/index.ts",
			"apps/aggregator/src/index.ts",
		]);

		assert.equal(plan.unit_mode, "focused");
		assert.deepEqual(plan.unit_packages, ["@emdash-cms/marketplace", "@emdash-cms/aggregator"]);
	});

	it("runs unit, smoke, admin browser, visual, and E2E lanes for internal-utils changes", () => {
		const plan = createTestPlan(["packages/internal-utils/src/slugify.ts"]);

		assert.equal(plan.unit, true);
		assert.equal(plan.unit_mode, "full");
		assert.equal(plan.smoke, true);
		assert.equal(plan.browser, true);
		assert.equal(plan.browser_admin, true);
		assert.equal(plan.e2e_node, true);
		assert.equal(plan.e2e_cloudflare, true);
		assert.equal(plan.e2e_table, true);
		assert.equal(plan.visual, true);
		assert.equal(plan.preview, true);
	});

	it("runs core shards for packages consumed by core", () => {
		for (const path of [
			"packages/auth/src/index.ts",
			"packages/blocks/src/index.ts",
			"packages/internal-utils/src/slugify.ts",
			"packages/plugin-cli/src/index.ts",
			"packages/plugin-types/src/index.ts",
			"packages/registry-moderation/src/index.ts",
			"packages/registry-verification/src/index.ts",
		]) {
			assert.equal(createTestPlan([path]).unit_mode, "full", path);
		}
	});

	it("uses the complete package test set when core requires full unit coverage", () => {
		const plan = createTestPlan(["packages/core/src/index.ts"]);

		assert.equal(plan.unit_mode, "full");
		assert.ok(plan.unit_packages.includes("@emdash-cms/blocks"));
		assert.ok(plan.unit_packages.includes("@emdash-cms/registry-verification"));
		assert.ok(plan.unit_packages.includes("@emdash-cms/plugin-forms"));
		assert.ok(plan.unit_packages.includes("@emdash-cms/release-service"));
		assert.ok(plan.unit_packages.includes("@emdash-cms/sandbox-workerd"));
	});

	it("runs the workerd sandbox package tests when the sandbox changes", () => {
		const plan = createTestPlan(["packages/workerd/src/sandbox/runner.ts"]);

		assert.equal(plan.unit, true);
		assert.ok(plan.unit_packages.includes("@emdash-cms/sandbox-workerd"));
	});

	it("runs the tests of each package under packages/ and apps/ when a file in it changes, or names why not", () => {
		const missed = workspacePackages()
			.filter(({ hasTests, name }) => hasTests && !PACKAGES_OUTSIDE_THE_PACKAGE_JOB.has(name))
			.filter(({ dir, name }) => {
				const plan = createTestPlan([`${dir}package.json`]);
				return !plan.unit || !plan.unit_packages.includes(name);
			})
			.map(({ name }) => name);

		assert.deepEqual(missed, []);
	});

	it("names only packages that exist under packages/ and apps/ for unit tests", () => {
		// pnpm skips a --filter that matches no package without failing, so a
		// misspelled name would drop that package's tests silently.
		const names = new Set(workspacePackages().map(({ name }) => name));
		const unknown = createTestPlan([]).unit_packages.filter((name) => !names.has(name));

		assert.deepEqual(unknown, []);
	});

	it("runs the Cloudflare package tests when the adapter changes", () => {
		const plan = createTestPlan(["packages/cloudflare/src/image-endpoint.ts"]);

		assert.ok(plan.unit_packages.includes("@emdash-cms/cloudflare"));
	});

	it("marks a union that selects every lane as full", () => {
		const plan = createTestPlan([
			"packages/core/src/index.ts",
			"e2e/playground/media-ready.spec.ts",
		]);

		assert.equal(plan.full, true);
	});

	it("selects packaging coverage for templates", () => {
		const plan = createTestPlan(["templates/blog/src/content.config.ts"]);

		assert.equal(plan.smoke, true);
		assert.equal(plan.integration, true);
		assert.equal(plan.e2e_node, true);
		assert.equal(plan.e2e_cloudflare, true);
		assert.equal(plan.query_counts, true);
		assert.equal(plan.preview, false);
		assert.equal(plan.unit, false);
	});

	it("runs the Cloudflare package tests for Cloudflare templates", () => {
		const plan = createTestPlan(["templates/blog-cloudflare/astro.config.mjs"]);

		assert.equal(plan.unit, true);
		assert.equal(plan.unit_mode, "focused");
		assert.deepEqual(plan.unit_packages, ["@emdash-cms/cloudflare"]);
		assert.equal(plan.e2e_cloudflare, true);
	});

	it("fails closed for unknown paths", () => {
		const plan = createTestPlan(["future-system/src/index.ts"]);

		assert.equal(plan.full, true);
		assert.deepEqual(plan.unknown_paths, ["future-system/src/index.ts"]);
		for (const lane of TEST_LANES) assert.equal(plan[lane], true, lane);
	});

	it("fails closed for shared root configuration", () => {
		for (const path of [
			"package.json",
			"pnpm-lock.yaml",
			"playwright.config.ts",
			".github/workflows/ci.yml",
		]) {
			const plan = createTestPlan([path]);
			assert.equal(plan.full, true, path);
		}
	});

	it("fails closed when no paths are supplied", () => {
		assert.equal(createTestPlan([]).full, true);
		assert.equal(createTestPlan([]).docs, true);
	});

	it("rejects paths that cannot have come from a repository diff", () => {
		for (const path of ["../outside.ts", "/tmp/outside.ts", "packages\\core\\index.ts"]) {
			const plan = createTestPlan([path]);
			assert.equal(plan.full, true, path);
			assert.deepEqual(plan.unknown_paths, [path]);
		}
	});

	it("emits scalar outputs for GitHub Actions", () => {
		const output = formatGitHubOutput(createTestPlan(["packages/admin/src/index.ts"]));

		assert.ok(output.includes("unit=false\n"));
		assert.ok(output.includes("docs=false\n"));
		assert.ok(output.includes("d1=false\n"));
		assert.ok(output.includes("e2e_playground=false\n"));
		assert.ok(output.includes("browser_admin=true\n"));
		assert.ok(output.includes("browser_release=false\n"));
		assert.ok(output.includes("design_only=false\n"));
		assert.ok(output.includes("unit_mode=none\n"));
		assert.ok(output.includes("unit_packages=[]\n"));
		assert.ok(output.includes("unknown_paths=[]\n"));
		assert.ok(output.includes('plan={"unit":false,'));
	});

	it("reads changed paths from stdin in the CLI", () => {
		const script = fileURLToPath(new URL("./test-plan.mjs", import.meta.url));
		const output = execFileSync(process.execPath, [script, "--github-output"], {
			input: "packages/admin/src/index.ts\n",
			encoding: "utf8",
		});

		assert.ok(output.includes("browser=true\n"));
		assert.ok(output.includes("e2e_cloudflare=false\n"));
	});

	it("emits the docs selection for the workflow through the CLI", () => {
		const script = fileURLToPath(new URL("./test-plan.mjs", import.meta.url));
		for (const [path, unit] of [
			["docs/src/content/docs/guide.mdx", false],
			["packages/core/src/plugins/types.ts", true],
		]) {
			const output = execFileSync(process.execPath, [script, "--github-output"], {
				input: `${path}\n`,
				encoding: "utf8",
			});

			assert.ok(output.includes("docs=true\n"), path);
			assert.ok(output.includes(`unit=${unit}\n`), path);
		}
	});
});
