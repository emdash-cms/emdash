import { describe, expect, it, vi } from "vitest";

import { getRuntimeHolder } from "../../../src/astro/runtime-holder.js";
import { MediaRepository } from "../../../src/database/repositories/media.js";
import { buildCorePageGraph } from "../../../src/page/jsonld-graph.js";
import { resolvePageMetadata } from "../../../src/page/metadata.js";
import {
	resolveBodyHookPage,
	resolveSeoHead,
	resolveSeoPanelPage,
} from "../../../src/page/seo-contributions.js";
import { primeSeoPanel } from "../../../src/page/seo-panel.js";
import type {
	PublicPageContext,
	ResolvedHook,
	ResolvedPlugin,
} from "../../../src/plugins/types.js";
import { requestCached } from "../../../src/request-cache.js";
import { runWithContext } from "../../../src/request-context.js";
import {
	getSiteSettings,
	peekLoadedSiteSettings,
	setSiteSettings,
} from "../../../src/settings/index.js";
import { createSandboxTestRuntime } from "../../utils/sandbox-runtime.js";
import { createTestDatabase, setupTestDatabase } from "../../utils/test-db.js";

const panel = {
	title: "Panel title",
	description: "Panel description",
	image: "media-id",
	canonical: "/canonical",
	noIndex: false,
};

function createPage(): PublicPageContext {
	return {
		url: "https://example.com/posts/hello",
		path: "/posts/hello",
		locale: null,
		kind: "content",
		pageType: "article",
		title: "Template title",
		description: "Template description",
		canonical: null,
		image: null,
		siteUrl: "https://example.com",
		content: { collection: "posts", id: "post-id", slug: "hello" },
	};
}

function hook<T>(handler: T): ResolvedHook<T> {
	return {
		pluginId: "page-test",
		handler,
		priority: 100,
		timeout: 5000,
		dependencies: [],
		errorPolicy: "continue",
		exclusive: false,
	};
}

describe("SEO panel page contributions", () => {
	it.each(["head first", "concurrent", "cold body first"])(
		"runs hooks once across head and body components (%s)",
		async (order) => {
			const db = await setupTestDatabase();
			const seen: PublicPageContext[] = [];
			const metadata = vi.fn(async ({ page }: { page: PublicPageContext }) => {
				seen.push(page);
				return { kind: "meta" as const, name: "description", content: page.description! };
			});
			const fragments = vi.fn(async ({ page }: { page: PublicPageContext }) => {
				seen.push(page);
				return {
					kind: "html" as const,
					placement: "body:end" as const,
					html: page.seo?.ogTitle ?? "",
				};
			});
			const plugin: ResolvedPlugin = {
				id: "page-test",
				version: "1.0.0",
				capabilities: ["hooks.page-fragments:register"],
				allowedHosts: [],
				storage: {},
				admin: { pages: [], widgets: [] },
				routes: {},
				hooks: { "page:metadata": hook(metadata), "page:fragments": hook(fragments) },
			};
			const { runtime } = createSandboxTestRuntime(db, { plugins: [plugin] });
			try {
				const image = await new MediaRepository(db).create({
					filename: "default.png",
					mimeType: "image/png",
					storageKey: "default.png",
				});
				await setSiteSettings(
					{
						url: "https://example.com",
						title: "Test Site",
						seo: { defaultOgImage: { mediaId: image.id } },
					},
					db,
				);
				const queries = vi.spyOn(db.getExecutor(), "executeQuery");
				await runWithContext({ db, editMode: false, routeCacheFill: true }, async () => {
					primeSeoPanel("posts", "post-id", { ...panel, image: null });
					const page = createPage();
					delete page.siteUrl;
					page.url = "https://preview.test/posts/hello";
					const head = async () => {
						const loadedSettings = await getSiteSettings();
						const resolved = await resolveSeoHead(page, loadedSettings.url, {
							siteSettings: loadedSettings,
						});
						expect(resolved.page.canonical).toBe("https://example.com/canonical");
						expect(resolved.coreGraph.nodes.get("website")).toMatchObject({
							name: "Test Site",
							url: "https://example.com",
						});
						return Promise.all([
							runtime.collectPageMetadata(resolved.hookPage),
							runtime.collectPageFragments(resolved.hookPage),
						]);
					};
					const body = async () => runtime.collectPageFragments(await resolveBodyHookPage(page));
					if (order === "concurrent") {
						await Promise.all([head(), body(), body()]);
					} else if (order === "cold body first") {
						await body();
						await head();
						await body();
					} else {
						await head();
						await body();
						await body();
					}
					expect(queries).toHaveBeenCalledTimes(2);
					expect(metadata).toHaveBeenCalledOnce();
					expect(fragments).toHaveBeenCalledOnce();
					expect(seen).toHaveLength(2);
					expect(seen[0]).toMatchObject({
						description: panel.description,
						seo: { ogTitle: panel.title },
						graphIds: { primaryimage: "https://example.com/canonical#primaryimage" },
					});
					expect(seen[1]).toEqual(seen[0]);
					expect(page.description).toBe("Template description");
				});
			} finally {
				await db.destroy();
			}
		},
	);

	it.each([false, true])(
		"shares cold body-only settings across fragment hooks (default image: %s)",
		async (withImage) => {
			const db = await setupTestDatabase();
			const holder = getRuntimeHolder();
			const previous = holder.instance;
			try {
				const fragments = vi.fn(async ({ page }: { page: PublicPageContext }) => ({
					kind: "html" as const,
					placement: "body:end" as const,
					html: page.graphIds?.primaryimage ?? "no image",
				}));
				const { runtime } = createSandboxTestRuntime(db, {
					plugins: [
						{
							id: "page-test",
							version: "1.0.0",
							capabilities: ["hooks.page-fragments:register"],
							allowedHosts: [],
							storage: {},
							admin: { pages: [], widgets: [] },
							routes: {},
							hooks: { "page:fragments": hook(fragments) },
						},
					],
				});
				holder.instance = runtime;
				if (withImage) {
					const image = await new MediaRepository(db).create({
						filename: "default.png",
						mimeType: "image/png",
						storageKey: "default.png",
					});
					await setSiteSettings({ seo: { defaultOgImage: { mediaId: image.id } } }, db);
				}
				const queries = vi.spyOn(db.getExecutor(), "executeQuery");
				await runWithContext({ db, editMode: false, routeCacheFill: true }, async () => {
					const page: PublicPageContext = {
						kind: "custom",
						url: "https://example.com/about",
						path: "/about",
					};
					const body = async () => runtime.collectPageFragments(await resolveBodyHookPage(page));
					const [first, second] = await Promise.all([body(), body()]);
					expect(first).toMatchObject([
						{ html: withImage ? "https://example.com/about#primaryimage" : "no image" },
					]);
					expect(second).toEqual(first);
					expect(fragments).toHaveBeenCalledOnce();
					expect(queries).toHaveBeenCalledTimes(withImage ? 2 : 1);
				});
			} finally {
				holder.instance = previous;
				await db.destroy();
			}
		},
	);

	it("does not load settings for a body-only page without page hooks", async () => {
		const db = createTestDatabase();
		const holder = getRuntimeHolder();
		const previous = holder.instance;
		try {
			holder.instance = createSandboxTestRuntime(db).runtime;
			const queries = vi.spyOn(db.getExecutor(), "executeQuery");
			await runWithContext({ db, editMode: false, routeCacheFill: true }, async () => {
				await resolveBodyHookPage(createPage());
				expect(await peekLoadedSiteSettings()).toBeNull();
				expect(queries).not.toHaveBeenCalled();
			});
		} finally {
			holder.instance = previous;
			await db.destroy();
		}
	});

	it("keeps distinct source contexts and effective site URLs independent", async () => {
		await runWithContext({ editMode: false }, async () => {
			primeSeoPanel("posts", "post-id", panel);
			const page = createPage();
			const first = await resolveSeoPanelPage(page);
			const otherPage = await resolveSeoPanelPage({ ...page, description: "Other template" });
			expect(otherPage).not.toBe(first);
			const otherSite = await resolveSeoPanelPage(page, "https://other.example");
			expect(first.canonical).toBe("https://example.com/canonical");
			expect(otherSite.canonical).toBe("https://other.example/canonical");
			const configuredSite = await resolveSeoPanelPage(page, "https://configured.example", {
				siteSettings: { url: "https://configured.example" },
			});
			expect(configuredSite.canonical).toBe("https://configured.example/canonical");
		});
	});

	it("does not cache an absent panel or leak an overlay to another request", async () => {
		const page = createPage();
		await runWithContext({ editMode: false }, async () => {
			const beforePrime = await resolveSeoPanelPage(page);
			expect(beforePrime.seo).toBeUndefined();
			expect(beforePrime.canonical).toBe("https://example.com/posts/hello");
			primeSeoPanel("posts", "post-id", panel);
			expect((await resolveSeoPanelPage(page)).seo?.ogTitle).toBe(panel.title);
		});
		await runWithContext({ editMode: false }, async () => {
			const freshRequest = await resolveSeoPanelPage(page);
			expect(freshRequest.seo).toBeUndefined();
			expect(freshRequest.canonical).toBe("https://example.com/posts/hello");
			primeSeoPanel("posts", "post-id", { ...panel, title: "New request title" });
			expect((await resolveSeoPanelPage(page)).seo?.ogTitle).toBe("New request title");
		});
		const outsideContext = await resolveSeoPanelPage(page);
		expect(outsideContext.seo).toBeUndefined();
		expect(outsideContext.canonical).toBe("https://example.com/posts/hello");
	});

	it.each([
		["per-ID", 2100, 1],
		["shared rewrite", 1900, 80],
	] as const)(
		"prunes stale references over the %s limit without dropping their node",
		(_limit, length, count) => {
			const page = createPage();
			const original = buildCorePageGraph(page);
			const coreGraph = buildCorePageGraph({
				...page,
				canonical: `https://example.com/${"a".repeat(length)}`,
			});
			const publisherId = "p".repeat(2048);
			const resolved = resolvePageMetadata(
				[
					{ kind: "jsonld-node", id: "publisher", mode: "merge", node: { "@id": publisherId } },
					{
						kind: "jsonld-node",
						id: "service",
						mode: "merge",
						node: {
							"@type": "Service",
							providers: Array.from({ length: 80 }, () => ({
								"@id": original.ids.get("publisher"),
							})),
							subjectOf: Array.from({ length: count }, () => ({
								"@id": original.ids.get("webpage"),
							})),
						},
					},
				],
				{ coreGraph, hookGraphIds: Object.fromEntries(original.ids) },
			);
			const parsed = JSON.parse(resolved.jsonld[0]!.json) as {
				"@graph": Array<Record<string, unknown>>;
			};
			const service = parsed["@graph"].find((node) => node["@type"] === "Service");
			expect(service?.providers).toEqual(
				Array.from({ length: 80 }, () => ({ "@id": publisherId })),
			);
			expect(service).not.toHaveProperty("subjectOf");
		},
	);

	it("isolates malformed JSON-LD and array-getter contributions per item without suppressing core graph", async () => {
		const db = createTestDatabase();
		const throwingNode: Record<string, unknown> = {};
		Object.defineProperty(throwingNode, "bad", {
			enumerable: true,
			get() {
				throw new Error("getter exploded");
			},
		});
		const cyclicNode: Record<string, unknown> = { "@type": "Thing", name: "Loop" };
		cyclicNode.self = cyclicNode;
		const cyclicPrimary: Record<string, unknown> = {
			"@context": "https://schema.org",
			"@type": "WebPage",
		};
		cyclicPrimary.self = cyclicPrimary;

		const plugin: ResolvedPlugin = {
			id: "page-test",
			version: "1.0.0",
			capabilities: [],
			allowedHosts: [],
			storage: {},
			admin: { pages: [], widgets: [] },
			routes: {},
			hooks: {
				"page:metadata": hook(async () => {
					const list: unknown[] = [
						{
							kind: "meta" as const,
							name: "robots",
							content: "index, follow",
						},
						undefined,
						{
							kind: "jsonld-node" as const,
							id: "throwing",
							mode: "replace" as const,
							node: throwingNode,
						},
						{
							kind: "jsonld-node" as const,
							id: "cyclic",
							mode: "replace" as const,
							node: cyclicNode,
						},
						{
							kind: "jsonld" as const,
							id: "primary",
							graph: cyclicPrimary,
						},
						{
							kind: "jsonld-node" as const,
							id: "valid",
							mode: "replace" as const,
							node: { "@type": "Thing", name: "Kept" },
						},
					];
					Object.defineProperty(list, 1, {
						enumerable: true,
						get() {
							throw new Error("array index getter exploded");
						},
					});
					return list;
				}),
			},
		};

		const { runtime } = createSandboxTestRuntime(db, { plugins: [plugin] });
		try {
			await runWithContext({ editMode: false }, async () => {
				const page = createPage();
				const contributions = await runtime.collectPageMetadata(page);
				expect(contributions).toContainEqual({
					kind: "meta",
					name: "robots",
					content: "index, follow",
				});
				expect(contributions).toContainEqual({
					kind: "jsonld-node",
					id: "valid",
					mode: "replace",
					node: { "@type": "Thing", name: "Kept" },
				});
				expect(contributions.some((c) => c.kind === "jsonld-node" && c.id === "throwing")).toBe(
					false,
				);
				const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
				try {
					const resolved = resolvePageMetadata(contributions, {
						coreGraph: buildCorePageGraph(page),
					});
					const primary = resolved.jsonld.find((s) => s.id === "primary");
					const parsed = primary
						? (JSON.parse(primary.json) as { "@graph"?: Array<Record<string, unknown>> })
						: null;
					const graph = parsed?.["@graph"] ?? [];
					expect(graph.some((n) => n["@type"] === "WebSite")).toBe(true);
					expect(graph.some((n) => n.name === "Kept")).toBe(true);
					expect(graph.some((n) => n.name === "Loop")).toBe(false);
				} finally {
					warnSpy.mockRestore();
				}
			});
		} finally {
			await db.destroy();
		}
	});

	it("reports the site-settings snapshot version to onRead on both request-cache and snapshot peek paths", async () => {
		const versionsFromCache: string[] = [];
		await runWithContext(
			{
				editMode: false,
				siteSettings: {
					onRead: (version) => versionsFromCache.push(version),
				},
			},
			async () => {
				await requestCached("siteSettingsSnapshot", async () => ({
					data: { title: "Cached Site" },
					version: "v-req-cache",
				}));
				await requestCached("siteSettings", async () => ({ title: "Cached Site" }));
				const peeked = await peekLoadedSiteSettings();
				expect(peeked?.title).toBe("Cached Site");
			},
		);
		expect(versionsFromCache).toEqual(["v-req-cache"]);

		const versionsFromSnapshot: string[] = [];
		await runWithContext(
			{
				editMode: false,
				siteSettings: {
					snapshot: {
						data: { title: "Snapshot Site" },
						version: "v-snapshot",
					},
					onRead: (version) => versionsFromSnapshot.push(version),
				},
			},
			async () => {
				const peeked = await peekLoadedSiteSettings();
				expect(peeked?.title).toBe("Snapshot Site");
			},
		);
		expect(versionsFromSnapshot).toEqual(["v-snapshot"]);
	});
});
