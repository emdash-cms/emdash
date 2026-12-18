import { describe, expect, it, vi } from "vitest";

import { resolveSeoPanelPage } from "../../../src/page/seo-contributions.js";
import { primeSeoPanel } from "../../../src/page/seo-panel.js";
import type {
	PublicPageContext,
	ResolvedHook,
	ResolvedPlugin,
} from "../../../src/plugins/types.js";
import { setRequestCacheEntry } from "../../../src/request-cache.js";
import { runWithContext } from "../../../src/request-context.js";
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
				await runWithContext({ editMode: false }, async () => {
					primeSeoPanel("posts", "post-id", panel);
					const page = createPage();
					delete page.siteUrl;
					setRequestCacheEntry("siteSettings", { url: "https://example.com" });
					const head = async () => {
						const resolved = await resolveSeoPanelPage(page, "https://example.com");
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
});
