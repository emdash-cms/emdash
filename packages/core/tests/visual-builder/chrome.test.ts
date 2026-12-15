import { Role, type Actor } from "@emdash-cms/auth";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("astro:middleware", () => ({
	defineMiddleware: (handler: unknown) => handler,
}));

import {
	BUILDER_PREVIEW_PARAM,
	injectChrome,
	loadSiteChrome,
	onRequest,
	renderChrome,
} from "../../src/astro/middleware/visual-builder-chrome.js";
import { layoutTag } from "../../src/cache/chrome-tags.js";
import { setI18nConfig } from "../../src/i18n/config.js";
import { ContentRepository } from "../../src/database/repositories/content.js";
import { SchemaRegistry } from "../../src/schema/registry.js";
import { createLayoutStore, type LayoutStore } from "../../src/visual-builder/store.js";
import { createTestRuntime, handlersFromRuntime } from "../utils/mcp-runtime.js";
import {
	describeEachDialect,
	setupForDialect,
	teardownForDialect,
	type DialectTestContext,
} from "../utils/test-db.js";

const actor = (id: string, role: Actor["role"]): Actor => ({ id, role });
const CONTRIBUTOR = actor("u-contributor", Role.CONTRIBUTOR);
const EDITOR = actor("u-editor", Role.EDITOR);

const HEADER = { kind: "header" } as const;
const FOOTER = { kind: "footer" } as const;

function layout(text: string) {
	return {
		sections: [
			{
				style: { base: {} },
				columns: [
					{
						share: 12,
						blocks: [{ type: "heading", text, level: 1, style: { base: {} } }],
					},
				],
			},
		],
	};
}

const SITE_PAGE =
	"<!doctype html><html><head><title>Post</title></head>" +
	'<body class="post"><main><p>post</p></main></body></html>';

type MiddlewareContext = Parameters<typeof onRequest>[0];

describeEachDialect("visual builder chrome", (dialect) => {
	let ctx: DialectTestContext;
	let store: LayoutStore;

	function context(
		pathname: string,
		options: { user?: Actor; isPrerendered?: boolean; request?: Request } = {},
	): MiddlewareContext {
		const url = new URL(`https://example.com${pathname}`);
		return {
			url,
			request: options.request ?? new Request(url),
			isPrerendered: options.isPrerendered ?? false,
			locals: { emdash: { db: ctx.db }, user: options.user },
			cache: undefined,
		} as unknown as MiddlewareContext;
	}

	const html = (body = SITE_PAGE, status = 200) =>
		new Response(body, { status, headers: { "content-type": "text/html; charset=utf-8" } });

	async function run(
		pathname: string,
		response: () => Response,
		options?: Parameters<typeof context>[1],
	) {
		const next = vi.fn(async () => response());
		const result = (await onRequest(context(pathname, options), next)) as Response;
		return { result, next };
	}

	async function publishSiteLayouts(headerText: string | null, footerText: string | null) {
		for (const [target, text] of [
			[HEADER, headerText],
			[FOOTER, footerText],
		] as const) {
			if (text === null) continue;
			await store.saveDraft(EDITOR, target, "en", layout(text));
			await store.publish(EDITOR, target, "en");
		}
	}

	async function createBuilderPage(
		authorId: string,
		options: { slug?: string; status?: "draft" | "published" } = {},
	) {
		const registry = new SchemaRegistry(ctx.db);
		if (!(await registry.getCollection("landing"))) {
			await registry.createCollection({
				slug: "landing",
				label: "Landing",
				labelSingular: "Landing",
				supports: ["revisions"],
				urlPattern: "/{slug}",
			});
			await registry.createField("landing", { slug: "title", label: "Title", type: "string" });
			await registry.createField("landing", { slug: "layout", label: "Layout", type: "json" });
		}
		const entry = await new ContentRepository(ctx.db).create({
			type: "landing",
			slug: options.slug ?? "welcome",
			data: { title: "Welcome page" },
			status: options.status ?? "published",
			authorId,
		});
		return { kind: "page", collection: "landing", id: entry.id } as const;
	}

	beforeEach(async () => {
		ctx = await setupForDialect(dialect);
		store = createLayoutStore(ctx.db, handlersFromRuntime(createTestRuntime(ctx.db)), undefined);
		for (const user of [CONTRIBUTOR, EDITOR]) {
			await ctx.db
				.insertInto("users")
				.values({ id: user.id, email: `${user.id}@example.com`, role: user.role })
				.execute();
		}
	});

	afterEach(async () => {
		await teardownForDialect(ctx);
	});

	describe("renderChrome", () => {
		it("renders the header, then the body, then the footer", async () => {
			await publishSiteLayouts("Top bar", "Bottom bar");
			await store.saveDraft(EDITOR, HEADER, "fr", layout("Haut"));
			await store.publish(EDITOR, HEADER, "fr");

			const en = renderChrome(await loadSiteChrome(store, "en"), "<p>post</p>");
			expect(en.indexOf("Top bar")).toBeGreaterThan(-1);
			expect(en.indexOf("Top bar")).toBeLessThan(en.indexOf("<p>post</p>"));
			expect(en.indexOf("<p>post</p>")).toBeLessThan(en.indexOf("Bottom bar"));
			expect(en).toContain("<header>");
			expect(en).toContain("<footer>");

			const fr = renderChrome(await loadSiteChrome(store, "fr"), "<p>post</p>");
			expect(fr).toContain("Haut");
			expect(fr).not.toContain("Top bar");
			expect(fr).not.toContain("<footer");
		});

		it("emits no header element when no header is published, or the published one is empty", async () => {
			await publishSiteLayouts(null, "Bottom bar");
			let wrapped = renderChrome(await loadSiteChrome(store, "en"), "<p>post</p>");
			expect(wrapped).not.toContain("<header");
			expect(wrapped).toContain("<p>post</p>");
			expect(wrapped).toContain("Bottom bar");

			await store.saveDraft(EDITOR, HEADER, "en", { sections: [] });
			await store.publish(EDITOR, HEADER, "en");
			wrapped = renderChrome(await loadSiteChrome(store, "en"), "<p>post</p>");
			expect(wrapped).not.toContain("<header");
		});

		it("never shows a draft header or footer", async () => {
			await publishSiteLayouts("Live header", "Live footer");
			await store.saveDraft(EDITOR, HEADER, "en", layout("Draft header"));
			await store.saveDraft(EDITOR, FOOTER, "en", layout("Draft footer"));

			const wrapped = renderChrome(await loadSiteChrome(store, "en"), "");
			expect(wrapped).toContain("Live header");
			expect(wrapped).toContain("Live footer");
			expect(wrapped).not.toContain("Draft");
		});
	});

	describe("middleware on Astro routes", () => {
		it("wraps a site page: header after <body>, footer before </body>, the page kept", async () => {
			await publishSiteLayouts("Top bar", "Bottom bar");
			const { result } = await run("/blog/post", () => html());
			const body = await result.text();

			const opening = body.indexOf('<body class="post">') + '<body class="post">'.length;
			expect(body.slice(opening).startsWith("<!--emdash-vb-header--><header>")).toBe(true);
			expect(body.indexOf("Top bar")).toBeLessThan(body.indexOf("<main><p>post</p></main>"));
			expect(body.indexOf("<main><p>post</p></main>")).toBeLessThan(body.indexOf("Bottom bar"));
			expect(body.lastIndexOf("</footer>")).toBeLessThan(body.lastIndexOf("</body>"));
			expect(result.status).toBe(200);
		});

		it("adds nothing when no header or footer is published", async () => {
			const { result } = await run("/blog/post", () => html());
			expect(await result.text()).toBe(SITE_PAGE);
		});

		it("does not wrap the same page twice when the middleware runs again in one request", async () => {
			await publishSiteLayouts("Top bar", "Bottom bar");
			const request = new Request("https://example.com/blog/post");
			const first = await run("/blog/post", () => html(), { request });
			const once = await first.result.text();
			const second = await run("/blog/post", () => html(once), { request });
			const twice = await second.result.text();
			expect(twice).toBe(once);
			expect(twice.match(/<header>/g)).toHaveLength(1);
			expect(twice.match(/<footer>/g)).toHaveLength(1);
		});

		it("skips /_emdash, prerendered, non-HTML responses and fragments without reading layouts", async () => {
			await publishSiteLayouts("Top bar", "Bottom bar");
			const queries: string[] = [];
			const spy = vi.spyOn(ctx.db, "selectFrom").mockImplementation((table) => {
				queries.push(String(table));
				throw new Error("no query expected");
			});

			const admin = await run("/_emdash/admin", () => html());
			expect(await admin.result.text()).toBe(SITE_PAGE);

			const prerendered = await run("/blog/post", () => html(), { isPrerendered: true });
			expect(await prerendered.result.text()).toBe(SITE_PAGE);

			const json = await run(
				"/api/data",
				() => new Response('{"ok":true}', { headers: { "content-type": "application/json" } }),
			);
			expect(await json.result.text()).toBe('{"ok":true}');

			const fragment = await run("/_server-islands/x", () => html("<p>island</p>"));
			expect(await fragment.result.text()).toBe("<p>island</p>");

			spy.mockRestore();
			expect(queries).toEqual([]);
		});

		it("reads the published header and footer once per request on the logged-out path", async () => {
			await publishSiteLayouts("Top bar", "Bottom bar");
			const sql: string[] = [];
			const spy = vi.spyOn(ctx.db, "selectFrom");
			const request = new Request("https://example.com/blog/post");
			await run("/blog/post", () => html(), { request });
			await run("/blog/post", () => html(), { request });
			for (const call of spy.mock.calls) sql.push(String(call[0]));
			spy.mockRestore();

			expect(sql.filter((table) => table.startsWith("_emdash_layout"))).toHaveLength(2);
			expect(sql.filter((table) => !table.startsWith("_emdash_layout"))).toEqual([]);
		});
	});

	describe("route cache tags", () => {
		const cached = (options: { maxAge?: number; tags?: string[]; enabled?: boolean }) => {
			const set = vi.fn();
			return {
				set,
				cache: {
					enabled: options.enabled ?? true,
					options: { maxAge: options.maxAge, tags: options.tags ?? [] },
					set,
				},
			};
		};
		const withCache = (pathname: string, cache: unknown) =>
			({ ...context(pathname), cache }) as unknown as MiddlewareContext;

		it("tags a cached page with both layouts when neither is published yet", async () => {
			const { set, cache } = cached({ maxAge: 60 });
			await onRequest(withCache("/blog/post", cache), async () => html());
			expect(set).toHaveBeenCalledWith({
				tags: [layoutTag("header", "en"), layoutTag("footer", "en")],
			});
		});

		it("tags a page whose chrome is not wrapped, such as a fragment", async () => {
			const { set, cache } = cached({ tags: ["emdash:settings"] });
			await onRequest(withCache("/_server-islands/x", cache), async () => html("<p>island</p>"));
			expect(set).toHaveBeenCalledOnce();
		});

		it("leaves an uncached route, a disabled cache and non-HTML responses untagged", async () => {
			const uncached = cached({});
			await onRequest(withCache("/blog/post", uncached.cache), async () => html());
			const disabled = cached({ maxAge: 60, enabled: false });
			await onRequest(withCache("/blog/post", disabled.cache), async () => html());
			const json = cached({ maxAge: 60 });
			await onRequest(
				withCache("/api/data", json.cache),
				async () => new Response("{}", { headers: { "content-type": "application/json" } }),
			);
			expect(uncached.set).not.toHaveBeenCalled();
			expect(disabled.set).not.toHaveBeenCalled();
			expect(json.set).not.toHaveBeenCalled();
		});
	});

	describe("builder pages", () => {
		const notFound = () => html("<!doctype html><html><body>404</body></html>", 404);

		it("renders a published page between the header and footer", async () => {
			await publishSiteLayouts("Top bar", "Bottom bar");
			const page = await createBuilderPage(EDITOR.id, { status: "draft" });
			await store.saveDraft(EDITOR, page, "en", layout("Welcome heading"));
			await store.publish(EDITOR, page, "en");

			const { result } = await run("/welcome", notFound);
			const body = await result.text();
			expect(result.status).toBe(200);
			expect(body).toContain("<title>Welcome page</title>");
			expect(body.indexOf("Top bar")).toBeLessThan(body.indexOf("Welcome heading"));
			expect(body.indexOf("Welcome heading")).toBeLessThan(body.indexOf("Bottom bar"));
			expect(body).toMatch(/<main>.*Welcome heading.*<\/main>/s);
		});

		it("renders an empty main inside the chrome when the page has no layout", async () => {
			await publishSiteLayouts("Top bar", "Bottom bar");
			await createBuilderPage(EDITOR.id, { slug: "bare" });

			const body = await (await run("/bare", notFound)).result.text();
			expect(body.indexOf("Top bar")).toBeLessThan(body.indexOf("<main></main>"));
			expect(body.indexOf("<main></main>")).toBeLessThan(body.indexOf("Bottom bar"));
		});

		it("renders no header element around a page when none is published", async () => {
			await createBuilderPage(EDITOR.id, { slug: "bare" });
			const body = await (await run("/bare", notFound)).result.text();
			expect(body).toContain("<main></main>");
			expect(body).not.toContain("<header");
		});

		it("does not replace a path an Astro route already answers", async () => {
			await publishSiteLayouts("Top bar", "Bottom bar");
			await createBuilderPage(EDITOR.id, { slug: "welcome" });

			const { result } = await run("/welcome", () => html());
			const body = await result.text();
			expect(body).toContain("<main><p>post</p></main>");
			expect(body).not.toContain("Welcome page");
		});

		it("keeps a draft page off the public site and shows it only to an editor of it", async () => {
			const page = await createBuilderPage(EDITOR.id, { slug: "secret", status: "draft" });
			await store.saveDraft(EDITOR, page, "en", layout("Draft heading"));
			const preview = `/secret?${BUILDER_PREVIEW_PARAM}=1`;

			for (const [path, user] of [
				["/secret", undefined],
				[preview, undefined],
				["/secret", EDITOR],
				[preview, CONTRIBUTOR],
			] as const) {
				const { result } = await run(path, notFound, { user });
				expect(result.status).toBe(404);
				expect(await result.text()).not.toContain("Draft heading");
			}

			const { result } = await run(preview, notFound, { user: EDITOR });
			const body = await result.text();
			expect(result.status).toBe(200);
			expect(body).toContain("Draft heading");
			expect(body).toContain('name="robots" content="noindex"');
			expect(result.headers.get("Cache-Control")).toBe("private, no-store");
		});

		it("serves the published layout, not the draft, to the public while an editor drafts", async () => {
			const page = await createBuilderPage(EDITOR.id, { slug: "news", status: "draft" });
			await store.saveDraft(EDITOR, page, "en", layout("Live heading"));
			await store.publish(EDITOR, page, "en");
			await store.saveDraft(EDITOR, page, "en", layout("Newer heading"));

			const publicBody = await (await run("/news", notFound)).result.text();
			expect(publicBody).toContain("Live heading");
			expect(publicBody).not.toContain("Newer heading");

			const editorBody = await (
				await run(`/news?${BUILDER_PREVIEW_PARAM}=1`, notFound, { user: EDITOR })
			).result.text();
			expect(editorBody).toContain("Newer heading");
		});

		it("leaves a 404 alone when the collection cannot hold a layout", async () => {
			const registry = new SchemaRegistry(ctx.db);
			await registry.createCollection({
				slug: "posts",
				label: "Posts",
				labelSingular: "Post",
				supports: ["revisions"],
			});
			await registry.createField("posts", { slug: "title", label: "Title", type: "string" });
			await new ContentRepository(ctx.db).create({
				type: "posts",
				slug: "hello",
				data: { title: "Hello" },
				status: "published",
				authorId: EDITOR.id,
			});

			const { result } = await run("/posts/hello", notFound);
			expect(result.status).toBe(404);
		});
	});

	describe("locale fallback", () => {
		afterEach(() => setI18nConfig(null));

		it("shows the published English header on a French request and tags the page with both locales", async () => {
			setI18nConfig({ defaultLocale: "en", locales: ["en", "fr"] });
			await publishSiteLayouts("English header", null);

			const fr = renderChrome(await loadSiteChrome(store, "fr"), "");
			expect(fr).toContain("English header");

			const set = vi.fn();
			const cache = { enabled: true, options: { maxAge: 60, tags: [] }, set };
			await onRequest(
				{ ...context("/fr/blog/post"), cache, currentLocale: "fr" } as unknown as MiddlewareContext,
				async () => html(),
			);
			expect(set).toHaveBeenCalledWith({
				tags: [
					layoutTag("header", "fr"),
					layoutTag("footer", "fr"),
					layoutTag("header", "en"),
					layoutTag("footer", "en"),
				],
			});
		});

		it("renders no chrome when no locale of the chain has one", async () => {
			setI18nConfig({ defaultLocale: "en", locales: ["en", "fr"] });
			const fr = await loadSiteChrome(store, "fr");
			expect(fr).toEqual({ header: "", footer: "" });
		});
	});

	describe("invalid stored layouts", () => {
		async function corrupt(id: string) {
			await ctx.db
				.updateTable("_emdash_layout_revisions")
				.set({ data: JSON.stringify({ sections: [{ nope: true }] }) })
				.where("id", "=", id)
				.execute();
		}

		it("does not fail a public page when the published header is invalid", async () => {
			const saved = await store.saveDraft(EDITOR, HEADER, "en", layout("Top bar"));
			await store.publish(EDITOR, HEADER, "en");
			await corrupt(saved.id);

			const { result } = await run("/blog/post", () => html());
			expect(result.status).toBe(200);
			expect(await result.text()).toBe(SITE_PAGE);
		});

		it("answers 404, not 500, for a builder page whose published layout is invalid", async () => {
			const notFound = () => html("<!doctype html><html><body>404</body></html>", 404);
			const page = await createBuilderPage(EDITOR.id, { slug: "broken", status: "draft" });
			await store.saveDraft(EDITOR, page, "en", layout("Fine"));
			await store.publish(EDITOR, page, "en");
			await ctx.db
				.updateTable("ec_landing" as never)
				.set({ layout: JSON.stringify({ sections: [{ nope: true }] }) } as never)
				.where("id" as never, "=", page.id as never)
				.execute();

			const { result } = await run("/broken", notFound);
			expect(result.status).toBe(404);
		});

		it("refuses an invalid layout on an ordinary content save", async () => {
			const page = await createBuilderPage(EDITOR.id, { slug: "saved", status: "draft" });
			const runtime = handlersFromRuntime(createTestRuntime(ctx.db));
			const result = await runtime.handleContentUpdate("landing", page.id, {
				data: { layout: { sections: [{ nope: true }] } },
				actor: { id: EDITOR.id, role: EDITOR.role },
			});
			expect(result.success).toBe(false);
		});
	});

	describe("injectChrome", () => {
		it("leaves a fragment and a document without a body as they are", () => {
			const chrome = { header: "<header>h</header>", footer: "<footer>f</footer>" };
			expect(injectChrome("<p>island</p>", chrome)).toBe("<p>island</p>");
			const noBody = "<!doctype html><html><head></head></html>";
			expect(injectChrome(noBody, chrome)).toBe(noBody);
		});

		it("finds the body tag when an attribute value holds a >", () => {
			const chrome = { header: "<header>h</header>", footer: "" };
			const page = '<!doctype html><html><head></head><body data-x="a>b"><p>x</p></body></html>';
			expect(injectChrome(page, chrome)).toBe(
				'<!doctype html><html><head></head><body data-x="a>b"><header>h</header><p>x</p></body></html>',
			);
		});
	});
});
