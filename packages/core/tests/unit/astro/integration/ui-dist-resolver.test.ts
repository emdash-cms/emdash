import {
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, posix, resolve } from "node:path";

import { build, createServer } from "vite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createCoreUiDistResolverPlugin } from "../../../../src/astro/integration/ui-dist-resolver.js";
import { resolveCorePackageRoot } from "../../../../src/astro/integration/vite-config.js";

function unwrapHook<T>(hook: T | { handler: T } | null | undefined): T {
	if (hook == null) throw new Error("Hook is not defined");
	if (typeof hook === "object" && "handler" in hook) return hook.handler;
	return hook;
}

const RUNTIME_IMPORT_RE =
	/(?:(?:import|export)\s+(?!type\b)(?:[^;"']*?\s+from\s+)?|import\s*\(\s*)["']([.#][^"']+)["']/g;

function listFiles(dir: string, predicate: (filePath: string) => boolean): string[] {
	const results: string[] = [];
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const full = join(dir, entry.name);
		if (entry.isDirectory()) {
			results.push(...listFiles(full, predicate));
		} else if (predicate(full)) {
			results.push(full);
		}
	}
	return results;
}

describe("createCoreUiDistResolverPlugin", () => {
	let dir: string;
	let coreRoot: string;

	beforeEach(() => {
		dir = realpathSync(mkdtempSync(join(tmpdir(), "emdash-ui-dist-resolver-")));
		coreRoot = join(dir, "packages", "core");
		mkdirSync(join(coreRoot, "src", "components", "widgets"), { recursive: true });
		mkdirSync(join(coreRoot, "src", "astro", "routes"), { recursive: true });
		mkdirSync(join(coreRoot, "dist", "settings"), { recursive: true });
		mkdirSync(join(coreRoot, "dist", "api"), { recursive: true });
		mkdirSync(join(coreRoot, "dist", "components"), { recursive: true });

		writeFileSync(
			join(coreRoot, "package.json"),
			JSON.stringify({
				name: "emdash",
				imports: {
					"#settings/*": "./src/settings/*",
					"#api/*": "./src/api/*",
					"#types": "./src/astro/types.js",
				},
			}),
		);
		writeFileSync(join(coreRoot, "src", "components", "EmDashHead.astro"), "");
		writeFileSync(join(coreRoot, "src", "astro", "routes", "admin.astro"), "");
		writeFileSync(join(coreRoot, "dist", "query.mjs"), "export {};\n");
		writeFileSync(join(coreRoot, "dist", "settings", "index.mjs"), "export {};\n");
		writeFileSync(join(coreRoot, "dist", "api", "authorize.mjs"), "export {};\n");
		writeFileSync(join(coreRoot, "dist", "components", "index.mjs"), "export {};\n");
	});

	afterEach(() => {
		rmSync(dir, { recursive: true, force: true });
	});

	function resolveWith(source: string, importer: string | undefined, root: string = coreRoot) {
		const plugin = createCoreUiDistResolverPlugin({ corePackageRoot: root });
		const resolveId = unwrapHook(plugin.resolveId);
		// eslint-disable-next-line typescript/no-unsafe-type-assertion -- the hook does not use its Rollup context.
		return resolveId.call({} as never, source, importer, { attributes: {}, isEntry: false });
	}

	it("keeps resolving src modules during Vite dev serve", async () => {
		mkdirSync(join(coreRoot, "src", "settings"), { recursive: true });
		const srcSettings = join(coreRoot, "src", "settings", "index.ts");
		const component = join(coreRoot, "src", "components", "FakeComponent.ts");
		writeFileSync(srcSettings, 'export const marker = "FROM_SRC";\n');
		writeFileSync(component, 'export { marker } from "../settings/index.js";\n');

		const server = await createServer({
			configFile: false,
			root: dir,
			logLevel: "silent",
			server: { middlewareMode: true, ws: false },
			plugins: [createCoreUiDistResolverPlugin({ corePackageRoot: coreRoot })],
		});
		try {
			const resolved = await server.pluginContainer.resolveId("../settings/index.js", component);
			expect(resolved?.id.replaceAll("\\", "/")).toBe(srcSettings.replaceAll("\\", "/"));
		} finally {
			await server.close();
		}
	});

	it("redirects relative imports and extensionless directory imports from components to matching dist entries", () => {
		const importer = join(coreRoot, "src", "components", "EmDashHead.astro");
		const widgetImporter = join(coreRoot, "src", "components", "widgets", "RecentPosts.astro");

		expect(resolveWith("../settings/index.js", importer)).toBe(
			`${coreRoot.replaceAll("\\", "/")}/dist/settings/index.mjs`,
		);
		expect(resolveWith("../settings", importer)).toBe(
			`${coreRoot.replaceAll("\\", "/")}/dist/settings/index.mjs`,
		);
		expect(resolveWith("../../query.js", widgetImporter)).toBe(
			`${coreRoot.replaceAll("\\", "/")}/dist/query.mjs`,
		);
		expect(resolveWith("../settings/index.js?v=1", importer)).toBe(
			`${coreRoot.replaceAll("\\", "/")}/dist/settings/index.mjs?v=1`,
		);
	});

	it("redirects # subpath imports from .astro routes to matching dist entries", () => {
		const routeImporter = join(coreRoot, "src", "astro", "routes", "admin.astro");

		expect(resolveWith("#settings/index.js", routeImporter)).toBe(
			`${coreRoot.replaceAll("\\", "/")}/dist/settings/index.mjs`,
		);
		expect(resolveWith("#api/authorize.js", routeImporter)).toBe(
			`${coreRoot.replaceAll("\\", "/")}/dist/api/authorize.mjs`,
		);
	});

	it("leaves components, .astro files, .css files, missing dist entries, bare packages, and external importers untouched", () => {
		const importer = join(coreRoot, "src", "components", "EmDashHead.astro");

		expect(resolveWith("./index.js", importer)).toBeUndefined();
		expect(resolveWith("./JsonLdScript.astro", importer)).toBeUndefined();
		expect(resolveWith("../styles/base.css", importer)).toBeUndefined();
		expect(resolveWith("../utils/sanitize.js", importer)).toBeUndefined();
		expect(resolveWith("astro-portabletext", importer)).toBeUndefined();
		expect(resolveWith("virtual:emdash/config", importer)).toBeUndefined();
		expect(resolveWith("../settings/index.js", "/site/src/pages/index.astro")).toBeUndefined();
		expect(resolveWith("../settings/index.js", undefined)).toBeUndefined();
	});

	it("preserves symlinked package identity and deduplicates under preserveSymlinks", async () => {
		mkdirSync(join(coreRoot, "src", "settings"), { recursive: true });
		writeFileSync(
			join(coreRoot, "src", "settings", "index.ts"),
			'export const state = { count: 0, source: "src" };\n',
		);
		writeFileSync(
			join(coreRoot, "dist", "settings", "index.mjs"),
			'export const state = { count: 0, source: "dist" };\n',
		);
		writeFileSync(
			join(coreRoot, "src", "components", "FakeComponent.ts"),
			'export { state as uiState } from "../settings/index.js";\n',
		);
		writeFileSync(
			join(coreRoot, "dist", "entry.mjs"),
			'export { state as distState } from "./settings/index.mjs";\n',
		);

		const siteDir = join(dir, "site");
		const nodeModulesDir = join(siteDir, "node_modules");
		mkdirSync(nodeModulesDir, { recursive: true });
		const symlinkPkgRoot = join(nodeModulesDir, "emdash");
		symlinkSync(coreRoot, symlinkPkgRoot, "dir");

		const symlinkImporter = join(symlinkPkgRoot, "src", "components", "EmDashHead.astro");
		expect(resolveWith("../settings/index.js", symlinkImporter)).toBe(
			`${symlinkPkgRoot.replaceAll("\\", "/")}/dist/settings/index.mjs`,
		);

		const entry = join(siteDir, "consumer.ts");
		writeFileSync(
			entry,
			[
				`import { distState } from ${JSON.stringify(join(symlinkPkgRoot, "dist", "entry.mjs"))};`,
				`import { uiState } from ${JSON.stringify(join(symlinkPkgRoot, "src", "components", "FakeComponent.ts"))};`,
				"export const sameInstance = distState === uiState;",
				"export { distState, uiState };",
			].join("\n"),
		);

		const output = await build({
			configFile: false,
			logLevel: "silent",
			resolve: { preserveSymlinks: true },
			plugins: [createCoreUiDistResolverPlugin({ corePackageRoot: coreRoot })],
			build: {
				write: false,
				lib: { entry, formats: ["es"], fileName: "bundle" },
			},
		});

		const chunks = Array.isArray(output) ? output : [output];
		const code = chunks
			.flatMap((result) => ("output" in result ? result.output : []))
			.filter((item) => item.type === "chunk")
			.map((chunk) => chunk.code)
			.join("\n");

		expect(code).not.toContain('source: "src"');
		expect(code.match(/source:\s*"dist"/g)).toHaveLength(1);
	});

	it("handles Vite query suffixes and /@fs/ importer prefixes", () => {
		const importer = join(coreRoot, "src", "components", "EmDashHead.astro");
		const viteImporter = importer.replaceAll("\\", "/");
		const fsPrefixed = viteImporter.startsWith("/")
			? `/@fs${viteImporter}`
			: `/@fs/${viteImporter}`;

		expect(resolveWith("../settings/index.js", `${importer}?astro&type=script`)).toBe(
			`${coreRoot.replaceAll("\\", "/")}/dist/settings/index.mjs`,
		);
		expect(resolveWith("../settings/index.js", fsPrefixed)).toBe(
			`${coreRoot.replaceAll("\\", "/")}/dist/settings/index.mjs`,
		);
	});

	it("deduplicates a Vite build importing both a dist entrypoint and a source component", async () => {
		mkdirSync(join(coreRoot, "src", "settings"), { recursive: true });
		writeFileSync(
			join(coreRoot, "src", "settings", "index.ts"),
			'export const marker = "FROM_SRC_DUPLICATE";\n',
		);
		writeFileSync(
			join(coreRoot, "dist", "settings", "index.mjs"),
			'export const marker = "FROM_DIST_SINGLETON";\n',
		);
		writeFileSync(
			join(coreRoot, "src", "components", "FakeComponent.ts"),
			'export { marker } from "../settings/index.js";\n',
		);
		writeFileSync(
			join(coreRoot, "dist", "entry.mjs"),
			'export { marker as distMarker } from "./settings/index.mjs";\n',
		);

		const entry = join(dir, "consumer.ts");
		writeFileSync(
			entry,
			[
				`import { distMarker } from ${JSON.stringify(join(coreRoot, "dist", "entry.mjs"))};`,
				`import { marker as uiMarker } from ${JSON.stringify(join(coreRoot, "src", "components", "FakeComponent.ts"))};`,
				"export { distMarker, uiMarker };",
			].join("\n"),
		);

		const output = await build({
			configFile: false,
			logLevel: "silent",
			plugins: [createCoreUiDistResolverPlugin({ corePackageRoot: coreRoot })],
			build: {
				write: false,
				lib: { entry, formats: ["es"], fileName: "bundle" },
			},
		});

		const chunks = Array.isArray(output) ? output : [output];
		const code = chunks
			.flatMap((result) => ("output" in result ? result.output : []))
			.filter((item) => item.type === "chunk")
			.map((chunk) => chunk.code)
			.join("\n");

		expect(code).toContain("FROM_DIST_SINGLETON");
		expect(code).not.toContain("FROM_SRC_DUPLICATE");
	});

	it("redirects every runtime import in shipped UI components and .astro routes to a built dist entry", () => {
		const realCoreRoot = resolveCorePackageRoot();
		expect(realCoreRoot).toBeDefined();
		const plugin = createCoreUiDistResolverPlugin({ corePackageRoot: realCoreRoot! });
		const resolveId = unwrapHook(plugin.resolveId);

		const shippedSourceFiles = [
			...listFiles(resolve(realCoreRoot!, "src", "components"), (f) =>
				/\.(?:astro|ts|tsx)$/.test(f),
			),
			...listFiles(resolve(realCoreRoot!, "src", "astro", "routes"), (f) => f.endsWith(".astro")),
		];

		// `utils/sanitize.ts` is only dynamically imported by HtmlBlock.astro and Embed.astro
		// (not duplicated anywhere else in core's dist bundle).
		const allowedSourceOnly = new Set(["utils/sanitize.js"]);
		const unresolved: string[] = [];
		let checked = 0;

		for (const filePath of shippedSourceFiles) {
			const content = readFileSync(filePath, "utf8");
			const relFile = filePath.slice(realCoreRoot!.length + 1).replaceAll("\\", "/");
			for (const match of content.matchAll(RUNTIME_IMPORT_RE)) {
				const specifier = match[1]!;
				if (specifier.endsWith(".astro") || specifier.endsWith(".css")) continue;
				if (specifier.startsWith(".")) {
					const target = posix.join(posix.dirname(relFile), specifier);
					if (target.startsWith("src/components/")) continue;
					if (!target.startsWith("src/")) continue;
					const relFromSrc = target.slice("src/".length);
					if (allowedSourceOnly.has(relFromSrc)) continue;
				}

				checked++;
				// eslint-disable-next-line typescript/no-unsafe-type-assertion -- minimal hook context for unit testing.
				const resolved = resolveId.call({} as never, specifier, filePath, {
					attributes: {},
					isEntry: false,
				});
				if (typeof resolved !== "string" || !resolved.includes("/dist/")) {
					unresolved.push(`${relFile} -> ${specifier}`);
				}
			}
		}

		expect(checked).toBeGreaterThan(25);
		expect(unresolved).toEqual([]);
	});
});
