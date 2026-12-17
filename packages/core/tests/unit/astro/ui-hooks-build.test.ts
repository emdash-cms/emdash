import { execFile } from "node:child_process";
import { cp, mkdtemp, readFile, readdir, rm, symlink, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

import { describe, expect, it } from "vitest";

const execFileAsync = promisify(execFile);
const repositoryRoot = resolve(import.meta.dirname, "../../../../..");

async function writeFixtureFile(root: string, relativePath: string, contents: string) {
	const path = join(root, relativePath);
	await mkdir(resolve(path, ".."), { recursive: true });
	await writeFile(path, contents);
}

describe("emdash/ui/hooks production build", () => {
	it(
		"does not pull Portable Text styles into pages that only use page hooks",
		{ timeout: 90_000 },
		async () => {
			const fixture = await mkdtemp(join(tmpdir(), "emdash-ui-hooks-"));

			try {
				const fixtureNodeModules = join(fixture, "node_modules");
				await mkdir(fixtureNodeModules);
				for (const dependency of await readdir(
					join(repositoryRoot, "packages/core/node_modules"),
				)) {
					if (dependency === "emdash") continue;
					await symlink(
						join(repositoryRoot, "packages/core/node_modules", dependency),
						join(fixtureNodeModules, dependency),
					);
				}
				const fixtureEmdash = join(fixtureNodeModules, "emdash");
				await mkdir(fixtureEmdash);
				await cp(join(repositoryRoot, "packages/core/src"), join(fixtureEmdash, "src"), {
					recursive: true,
				});
				await cp(
					join(repositoryRoot, "packages/core/package.json"),
					join(fixtureEmdash, "package.json"),
				);
				const coreDist = join(repositoryRoot, "packages/core/dist");
				try {
					await cp(coreDist, join(fixtureEmdash, "dist"), { recursive: true });
				} catch (error) {
					if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
				}
				const emdashNodeModules = join(fixtureEmdash, "node_modules");
				await mkdir(emdashNodeModules);
				for (const dependency of await readdir(
					join(repositoryRoot, "packages/core/node_modules"),
				)) {
					await symlink(
						join(repositoryRoot, "packages/core/node_modules", dependency),
						join(emdashNodeModules, dependency),
					);
				}
				await writeFixtureFile(
					fixture,
					"package.json",
					'{"name":"emdash-ui-hooks-fixture","private":true,"type":"module"}',
				);
				await writeFixtureFile(
					fixture,
					"astro.config.mjs",
					`import { defineConfig } from "astro/config";

const virtualModules = {
	name: "emdash-ui-hooks-test-virtual-modules",
	resolveId(id) {
		if (id === "virtual:emdash/config" || id === "virtual:emdash/block-components" || id === "virtual:emdash/media-providers" || id === "virtual:emdash/dialect") return "\\0" + id;
	},
	load(id) {
		if (id === "\\0virtual:emdash/config") return "export default {};";
		if (id === "\\0virtual:emdash/block-components") return "export const pluginBlockComponents = {};";
		if (id === "\\0virtual:emdash/media-providers") return "export const mediaProviders = [];";
		if (id === "\\0virtual:emdash/dialect") return "export const createDialect = undefined; export const createCoalescingDialect = undefined; export const createRequestScopedDb = undefined; export const dialectType = undefined;";
	},
};

export default defineConfig({
	build: { format: "directory", inlineStylesheets: "never" },
	vite: { plugins: [virtualModules] },
});
`,
				);
				await writeFixtureFile(
					fixture,
					"src/pages/index.astro",
					`---
import { EmDashHead, EmDashBodyStart, EmDashBodyEnd } from "emdash/ui/hooks";
const page = { title: "Hook-only page", pageTitle: "Hook-only page", pageType: "website", url: "https://example.test/" };
---
<html><head><title>Hook-only page</title><EmDashHead page={page} /></head><body><EmDashBodyStart page={page} />Hook-only<EmDashBodyEnd page={page} /></body></html>
`,
				);
				await writeFixtureFile(
					fixture,
					"src/pages/legacy-hooks.astro",
					`---
import { EmDashHead, EmDashBodyStart, EmDashBodyEnd } from "emdash/ui";
const page = { title: "Legacy hooks page", pageTitle: "Legacy hooks page", pageType: "website", url: "https://example.test/legacy-hooks" };
---
<html><head><title>Legacy hooks page</title><EmDashHead page={page} /></head><body><EmDashBodyStart page={page} />Legacy hooks-only<EmDashBodyEnd page={page} /></body></html>
`,
				);
				await writeFixtureFile(
					fixture,
					"src/pages/control.astro",
					`---
import { EmDashHead, EmDashBodyStart, EmDashBodyEnd, PortableText } from "emdash/ui";
const page = { title: "Portable Text control", pageTitle: "Portable Text control", pageType: "website", url: "https://example.test/control" };
const value = [{ _type: "block", children: [{ _type: "span", text: "Portable Text control" }], markDefs: [], style: "normal" }];
---
<html><head><title>Portable Text control</title><EmDashHead page={page} /></head><body><EmDashBodyStart page={page} /><PortableText value={value} /><EmDashBodyEnd page={page} /></body></html>
`,
				);

				try {
					await execFileAsync(
						join(repositoryRoot, "packages/core/node_modules/.bin/astro"),
						["build"],
						{
							cwd: fixture,
							env: { ...process.env, ASTRO_TELEMETRY_DISABLED: "1" },
							timeout: 60_000,
							maxBuffer: 10 * 1024 * 1024,
						},
					);
				} catch (error) {
					const details = error as { stdout?: string; stderr?: string };
					throw new Error(`${details.stderr ?? ""}\n${details.stdout ?? ""}`, { cause: error });
				}

				const hookOnly = await readFile(join(fixture, "dist/index.html"), "utf8");
				const legacyHooks = await readFile(join(fixture, "dist/legacy-hooks/index.html"), "utf8");
				const control = await readFile(join(fixture, "dist/control/index.html"), "utf8");
				expect(hookOnly).toContain('property="og:title" content="Hook-only page"');
				expect(hookOnly).not.toMatch(/<link[^>]+stylesheet/);
				expect(legacyHooks).toContain('property="og:title" content="Legacy hooks page"');
				expect(control).toContain('property="og:title" content="Portable Text control"');
				expect(control).toContain(">Portable Text control</p>");
				expect(control).toMatch(/<link[^>]+stylesheet/);
				const stylesheetHref = control.match(/<link[^>]+rel="stylesheet"[^>]+href="([^"]+)"/)?.[1];
				expect(stylesheetHref).toBeDefined();
				const stylesheet = await readFile(
					join(fixture, "dist", stylesheetHref!.replace(/^\//, "")),
					"utf8",
				);
				expect(stylesheet).toContain(".emdash-image");
			} finally {
				await rm(fixture, { recursive: true, force: true });
			}
		},
	);
});
