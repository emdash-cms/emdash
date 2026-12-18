import { describe, expect, it, vi } from "vitest";

import { buildCorePageGraph } from "../../../src/page/jsonld-graph.js";
import { resolvePageMetadata } from "../../../src/page/metadata.js";
import { resolveSeoPanelPage } from "../../../src/page/seo-contributions.js";
import { primeSeoPanel } from "../../../src/page/seo-panel.js";
import type {
	PublicPageContext,
	ResolvedHook,
	ResolvedPlugin,
} from "../../../src/plugins/types.js";
import { requestCached } from "../../../src/request-cache.js";
import { runWithContext } from "../../../src/request-context.js";
import { peekLoadedSiteSettings } from "../../../src/settings/index.js";
import { createSandboxTestRuntime } from "../../utils/sandbox-runtime.js";
import { createTestDatabase } from "../../utils/test-db.js";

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
	it.each([false, true])(
		"runs hooks once across head and body components (concurrent: %s)",
		async (concurrent) => {
			const db = createTestDatabase();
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
				await runWithContext({ editMode: false, routeCacheFill: true }, async () => {
					primeSeoPanel("posts", "post-id", panel);
					const page = createPage();
					delete page.siteUrl;
					const siteSettings = {
						url: "https://example.com",
						title: "Test Site",
						seo: { authorUrlPattern: "/authors/{slug}/" },
					};
					const head = async () => {
						const loadedSettings = await requestCached("siteSettings", async () => {
							await Promise.resolve();
							return siteSettings;
						});
						const resolved = await resolveSeoPanelPage(page, "https://example.com", {
							siteSettings: loadedSettings,
						});
						return Promise.all([
							runtime.collectPageMetadata(resolved),
							runtime.collectPageFragments(resolved),
						]);
					};
					const body = async () => runtime.collectPageFragments(await resolveSeoPanelPage(page));
					if (concurrent) {
						await Promise.all([head(), body(), body()]);
					} else {
						await head();
						await body();
						await body();
					}
					expect(metadata).toHaveBeenCalledOnce();
					expect(fragments).toHaveBeenCalledOnce();
					expect(seen).toHaveLength(2);
					expect(seen[0]).toMatchObject({
						description: panel.description,
						seo: { ogTitle: panel.title },
					});
					expect(seen[1]).toEqual(seen[0]);
					expect(page.description).toBe("Template description");
				});
			} finally {
				await db.destroy();
			}
		},
	);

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
