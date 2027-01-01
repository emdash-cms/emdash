import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { describe, expect, it, vi } from "vitest";

import {
	hasUserDefinedPublicRoute,
	injectCoreRoutes,
	injectRoutes,
} from "../../../src/astro/integration/routes.js";
import * as mediaReplaceRoute from "../../../src/astro/routes/api/media/[id]/replace.js";
import * as mediaUploadRoute from "../../../src/astro/routes/api/media/[id]/upload.js";
import { GET as getMediaFile } from "../../../src/astro/routes/api/media/file/[...key].js";
import * as bulkTagRoute from "../../../src/astro/routes/api/taxonomies/bulk-tag.js";

const SRC_ROUTES_DIR = join(dirname(fileURLToPath(import.meta.url)), "../../../src/astro/routes");

function resolveSourceRouteFile(entrypoint: string): string {
	const normalized = entrypoint.replaceAll("\\", "/");
	const marker = "astro/routes/";
	const markerIndex = normalized.lastIndexOf(marker);
	if (markerIndex === -1) {
		throw new Error(`Route entrypoint has an unexpected shape: ${entrypoint}`);
	}
	const relative = normalized.slice(markerIndex + marker.length);
	if (relative.endsWith(".astro")) {
		return join(SRC_ROUTES_DIR, ...relative.split("/"));
	}
	const segments = relative
		.replace(/\.mjs$/, "")
		.split("/")
		.map((segment) => segment.replace(/_([^_]+)_/g, "[$1]"));
	const base = join(SRC_ROUTES_DIR, ...segments);
	return existsSync(`${base}.ts`) ? `${base}.ts` : `${base}.tsx`;
}

function mockMediaContext(key: string | undefined, contentType = "image/png") {
	const download = vi.fn().mockResolvedValue({
		body: new Uint8Array([1, 2, 3]),
		contentType,
		size: 3,
	});

	return {
		context: {
			params: { key },
			locals: {
				emdash: {
					storage: { download },
				},
			},
			request: new Request(`https://example.com/_emdash/api/media/file/${key}`),
		} as Parameters<typeof getMediaFile>[0],
		download,
	};
}

describe("core media route injection", () => {
	async function withTempSrcDir(files: Record<string, string>, fn: (srcDir: URL) => void) {
		const root = await mkdtemp(join(tmpdir(), "emdash-routes-"));
		try {
			const srcDir = join(root, "src");
			for (const [filePath, contents] of Object.entries(files)) {
				const fullPath = join(srcDir, filePath);
				await mkdir(dirname(fullPath), { recursive: true });
				await writeFile(fullPath, contents);
			}
			fn(pathToFileURL(srcDir));
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	}

	function collectRoutePatternsWithEntrypoints(srcDir?: URL): Array<{
		pattern: string;
		entrypoint: string;
	}> {
		const routes: Array<{ pattern: string; entrypoint: string }> = [];
		injectCoreRoutes((route) => routes.push(route), { srcDir });
		return routes;
	}

	function collectRoutePatterns(srcDir?: URL): string[] {
		return collectRoutePatternsWithEntrypoints(srcDir).map((route) => route.pattern);
	}

	it("uses a catch-all media file route so storage keys can contain slashes", () => {
		const routes: Array<{ pattern: string; entrypoint: string }> = [];
		injectCoreRoutes((route) => {
			routes.push({
				...route,
				entrypoint: route.entrypoint.replaceAll("\\", "/"),
			});
		});

		expect(routes).toContainEqual(
			expect.objectContaining({
				pattern: "/_emdash/api/media/file/[...key]",
				// Route entrypoints resolve to the compiled artifact; `[`/`]` are
				// rewritten to `_` (routeArtifactName) so rolldown's reserved
				// output placeholders can't mangle dynamic-route filenames.
				entrypoint: expect.stringContaining("api/media/file/_...key_"),
			}),
		);
	});

	it("registers the opaque media asset route before the dynamic media item route", () => {
		const patterns = collectRoutePatterns();
		const asset = patterns.indexOf("/_emdash/api/media/asset/[id]/[filename]");
		const mediaItem = patterns.indexOf("/_emdash/api/media/[id]");
		expect(asset).toBeGreaterThan(-1);
		expect(asset).toBeLessThan(mediaItem);
	});

	it("registers the pending-media upload route with PUT only", () => {
		const routes: Array<{ pattern: string; entrypoint: string }> = [];
		injectCoreRoutes((route) => routes.push(route));

		expect(routes).toContainEqual(
			expect.objectContaining({ pattern: "/_emdash/api/media/[id]/upload" }),
		);
		expect(mediaUploadRoute.PUT).toBeTypeOf("function");
		for (const method of ["GET", "POST", "PATCH", "DELETE"]) {
			expect(mediaUploadRoute).not.toHaveProperty(method);
		}
	});

	it("injects the relation and reference-edge API routes", () => {
		// Regression: these route files existed but were never wired into
		// injectCoreRoutes, so /_emdash/api/relations 404'd and the admin's
		// "Referenced by" backlinks panel silently hid itself.
		const routes = collectRoutePatterns();

		expect(routes).toContain("/_emdash/api/relations");
		expect(routes).toContain("/_emdash/api/relations/[id]");
		expect(routes).toContain(
			"/_emdash/api/content/[collection]/[id]/references/[relation]/children",
		);
		expect(routes).toContain(
			"/_emdash/api/content/[collection]/[id]/references/[relation]/parents",
		);
	});

	it("registers every core route pattern exactly once, pointing at a file that exists", () => {
		const routes = collectRoutePatternsWithEntrypoints();

		const seen = new Map<string, number>();
		for (const { pattern } of routes) {
			seen.set(pattern, (seen.get(pattern) ?? 0) + 1);
		}
		const duplicates = [...seen.entries()]
			.filter(([, count]) => count > 1)
			.map(([pattern]) => pattern);
		expect(duplicates).toEqual([]);

		for (const { pattern, entrypoint } of routes) {
			const sourceFile = resolveSourceRouteFile(entrypoint);
			expect(existsSync(sourceFile), `${pattern} -> ${sourceFile}`).toBe(true);
		}
	});

	it("registers the visual-editing action routes", () => {
		const patterns = collectRoutePatterns();
		expect(patterns).toContain("/_emdash/api/visual-editing/action-token");
		expect(patterns).toContain("/_emdash/api/visual-editing/toolbar-labels");
		expect(patterns).toContain("/_emdash/api/visual-editing/content/[collection]/[id]/publish");
	});

	it("registers the scheduled policy rejection dismissal route", () => {
		const patterns = collectRoutePatterns();
		expect(patterns).toContain("/_emdash/api/admin/scheduled-policy-rejections/[collection]/[id]");
	});

	it("injects the saved-entry plugin extension route", () => {
		const routes: Array<{ pattern: string; entrypoint: string }> = [];
		injectCoreRoutes((route) => routes.push(route));

		expect(routes).toContainEqual(
			expect.objectContaining({
				pattern:
					"/_emdash/api/content/[collection]/[id]/plugin-extensions/[pluginId]/[kind]/[extensionId]",
			}),
		);
	});

	it("registers the media replacement route with PUT only", () => {
		const routes: Array<{ pattern: string; entrypoint: string }> = [];
		injectCoreRoutes((route) => routes.push(route));

		expect(routes).toContainEqual(
			expect.objectContaining({ pattern: "/_emdash/api/media/[id]/replace" }),
		);
		expect(mediaReplaceRoute.PUT).toBeTypeOf("function");
		for (const method of ["GET", "POST", "PATCH", "DELETE"]) {
			expect(mediaReplaceRoute).not.toHaveProperty(method);
		}
	});

	it("registers static media folder routes before the dynamic media item route", () => {
		const patterns = collectRoutePatterns();
		const folders = patterns.indexOf("/_emdash/api/media/folders");
		const folder = patterns.indexOf("/_emdash/api/media/folders/[id]");
		const mediaItem = patterns.indexOf("/_emdash/api/media/[id]");

		expect(folders).toBeGreaterThan(-1);
		expect(folder).toBeGreaterThan(-1);
		expect(folders).toBeLessThan(mediaItem);
		expect(folder).toBeLessThan(mediaItem);
	});

	it("injects the maintenance bridge only when Cloudflare dev requests it", () => {
		const defaultRoutes: Array<{ pattern: string; entrypoint: string }> = [];
		injectCoreRoutes((route) => defaultRoutes.push(route));
		expect(defaultRoutes).not.toContainEqual(
			expect.objectContaining({ pattern: "/_emdash/api/dev/scheduled-tasks" }),
		);

		const cloudflareDevRoutes: Array<{ pattern: string; entrypoint: string }> = [];
		injectCoreRoutes((route) => cloudflareDevRoutes.push(route), {
			cloudflareDevScheduler: true,
		});
		expect(cloudflareDevRoutes).toContainEqual(
			expect.objectContaining({
				pattern: "/_emdash/api/dev/scheduled-tasks",
				entrypoint: expect.stringContaining("api/dev/scheduled-tasks"),
			}),
		);
	});

	it("injects default root SEO routes when the site does not define them", () => {
		const routes = collectRoutePatterns();

		expect(routes).toContain("/robots.txt");
		expect(routes).toContain("/sitemap.xml");
		expect(routes).toContain("/sitemap-[collection].xml");
	});

	it("skips root SEO routes that are defined by the site", async () => {
		await withTempSrcDir(
			{
				"pages/robots.txt.ts": "export const GET = () => new Response('');",
				"pages/sitemap.xml.ts": "export const GET = () => new Response('');",
			},
			(srcDir) => {
				const routes = collectRoutePatterns(srcDir);

				expect(routes).not.toContain("/robots.txt");
				expect(routes).not.toContain("/sitemap.xml");
				expect(routes).toContain("/sitemap-[collection].xml");
			},
		);
	});

	it("skips the collection sitemap route when the site defines its own", async () => {
		await withTempSrcDir(
			{
				"pages/sitemap-[collection].xml.ts": "export const GET = () => new Response('');",
			},
			(srcDir) => {
				const routes = collectRoutePatterns(srcDir);

				expect(routes).not.toContain("/sitemap-[collection].xml");
				expect(routes).toContain("/sitemap.xml");
				expect(routes).toContain("/robots.txt");
			},
		);
	});

	it("detects index route files for root public route overrides", async () => {
		await withTempSrcDir(
			{
				"pages/robots.txt/index.ts": "export const GET = () => new Response('');",
			},
			(srcDir) => {
				const routes = collectRoutePatterns(srcDir);

				expect(hasUserDefinedPublicRoute(srcDir, "robots.txt")).toBe(true);
				expect(hasUserDefinedPublicRoute(srcDir, "sitemap.xml")).toBe(false);
				expect(routes).not.toContain("/robots.txt");
				expect(routes).toContain("/sitemap.xml");
			},
		);
	});

	it("detects markdown and html route files for root public route overrides", async () => {
		await withTempSrcDir(
			{
				"pages/robots.txt.md": "# Robots",
				"pages/sitemap.xml/index.html": "<html></html>",
			},
			(srcDir) => {
				const routes = collectRoutePatterns(srcDir);

				expect(hasUserDefinedPublicRoute(srcDir, "robots.txt")).toBe(true);
				expect(hasUserDefinedPublicRoute(srcDir, "sitemap.xml")).toBe(true);
				expect(routes).not.toContain("/robots.txt");
				expect(routes).not.toContain("/sitemap.xml");
			},
		);
	});
});

it("registers the bulk tag route as a POST endpoint", () => {
	const routes: Array<{ pattern: string; entrypoint: string }> = [];
	injectCoreRoutes((route) => routes.push(route));
	expect(routes).toContainEqual(
		expect.objectContaining({ pattern: "/_emdash/api/taxonomies/bulk-tag" }),
	);
	expect(bulkTagRoute.POST).toBeTypeOf("function");
	expect(bulkTagRoute).not.toHaveProperty("GET");
});

describe("media file catch-all route", () => {
	it("passes slash-containing keys through to storage.download", async () => {
		const { context, download } = mockMediaContext("nested/path/file.png");

		const response = await getMediaFile(context);
		expect(response.status).toBe(200);
		expect(response.headers.get("Cache-Control")).toBe("public, max-age=0, must-revalidate");
		expect(download).toHaveBeenCalledWith("nested/path/file.png");
	});

	it("returns not found when the catch-all key is missing", async () => {
		const { context, download } = mockMediaContext(undefined);

		const response = await getMediaFile(context);
		expect(response.status).toBe(404);
		expect(download).not.toHaveBeenCalled();
	});

	it("keeps immutable caching for media that cannot be cropped", async () => {
		const { context } = mockMediaContext("clip.mp4", "video/mp4");

		const response = await getMediaFile(context);

		expect(response.headers.get("Cache-Control")).toBe("public, max-age=31536000, immutable");
	});

	it("serves image/bmp inline, same as the other safe raster types", async () => {
		const { context } = mockMediaContext("photo.bmp", "image/bmp");

		const response = await getMediaFile(context);

		expect(response.headers.get("Content-Disposition")).toBe("inline");
	});

	it("forces attachment for a type outside SAFE_INLINE_TYPES", async () => {
		const { context } = mockMediaContext("icon.svg", "image/svg+xml");

		const response = await getMediaFile(context);

		expect(response.headers.get("Content-Disposition")).toBe("attachment");
	});
});

describe("development-only route injection", () => {
	const DEV_ONLY_PATTERNS = [
		"/_emdash/api/typegen",
		"/_emdash/api/setup/dev-bypass",
		"/_emdash/api/auth/dev-bypass",
		"/_emdash/api/setup/dev-reset",
		"/_emdash/api/dev/emails",
	];

	function patternsFor(command?: "dev" | "build" | "preview" | "sync"): string[] {
		const routes: Array<{ pattern: string }> = [];
		injectCoreRoutes((route) => routes.push(route), { command });
		return routes.map((route) => route.pattern);
	}

	it.each(["build", "preview", "sync", undefined] as const)(
		"leaves development routes out for %s",
		(command) => {
			const patterns = patternsFor(command);
			for (const pattern of DEV_ONLY_PATTERNS) expect(patterns).not.toContain(pattern);
		},
	);

	it("injects development routes under astro dev", () => {
		const patterns = patternsFor("dev");
		for (const pattern of DEV_ONLY_PATTERNS) expect(patterns).toContain(pattern);
	});
});

describe("auth-mode route injection", () => {
	const PASSKEY_SETUP_PATTERNS = ["/_emdash/api/setup/admin", "/_emdash/api/setup/admin/verify"];

	function patternsFor(options: Parameters<typeof injectRoutes>[1]): string[] {
		const routes: Array<{ pattern: string }> = [];
		injectRoutes((route) => routes.push(route), options);
		return routes.map((route) => route.pattern);
	}

	it("injects the passkey setup step and built-in sign-in routes without external auth", () => {
		const patterns = patternsFor({ command: "build" });
		for (const pattern of PASSKEY_SETUP_PATTERNS) expect(patterns).toContain(pattern);
		expect(patterns).toContain("/_emdash/api/auth/passkey/options");
	});

	it("leaves the passkey setup step and built-in sign-in routes out of an external auth build", () => {
		const patterns = patternsFor({ command: "build", externalAuth: true });
		for (const pattern of PASSKEY_SETUP_PATTERNS) expect(patterns).not.toContain(pattern);
		expect(patterns).not.toContain("/_emdash/api/auth/passkey/options");
		expect(patterns).toContain("/_emdash/api/auth/me");
		expect(patterns).toContain("/_emdash/api/setup/status");
	});

	it("keeps the passkey setup step under astro dev with external auth", () => {
		const patterns = patternsFor({ command: "dev", externalAuth: true });
		for (const pattern of PASSKEY_SETUP_PATTERNS) expect(patterns).toContain(pattern);
	});
});

describe("marketplace route injection", () => {
	const MARKETPLACE_PATTERNS = [
		"/_emdash/api/admin/plugins/marketplace",
		"/_emdash/api/admin/plugins/marketplace/[id]",
		"/_emdash/api/admin/plugins/marketplace/[id]/icon",
		"/_emdash/api/admin/plugins/marketplace/[id]/install",
		"/_emdash/api/admin/themes/marketplace",
		"/_emdash/api/admin/themes/marketplace/[id]",
		"/_emdash/api/admin/themes/marketplace/[id]/thumbnail",
	];
	const INSTALLED_PLUGIN_PATTERNS = [
		"/_emdash/api/admin/plugins/updates",
		"/_emdash/api/admin/plugins/[id]/update",
		"/_emdash/api/admin/plugins/[id]/uninstall",
	];

	function patternsFor(marketplace?: boolean): string[] {
		const routes: Array<{ pattern: string }> = [];
		injectCoreRoutes((route) => routes.push(route), { marketplace });
		return routes.map((route) => route.pattern);
	}

	it("leaves the marketplace routes out when no marketplace is configured", () => {
		const patterns = patternsFor();
		for (const pattern of MARKETPLACE_PATTERNS) expect(patterns).not.toContain(pattern);
		for (const pattern of INSTALLED_PLUGIN_PATTERNS) expect(patterns).toContain(pattern);
	});

	it("injects the marketplace routes when a marketplace is configured", () => {
		const patterns = patternsFor(true);
		for (const pattern of MARKETPLACE_PATTERNS) expect(patterns).toContain(pattern);
		for (const pattern of INSTALLED_PLUGIN_PATTERNS) expect(patterns).toContain(pattern);
	});
});
