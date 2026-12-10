/**
 * Tests for the `toolbar` config modes.
 *
 * - `"server"` (default): current behavior — the toolbar is injected
 *   server-side for authenticated editors.
 * - `"client"`: public HTML is identical for everyone (bootstrap script,
 *   cache headers untouched). The full toolbar is only server-rendered for
 *   requests carrying the `_edit` param (editors only — everyone else is
 *   redirected to the canonical URL) or an active edit-mode/preview signal.
 * - `false`: no toolbar, no bootstrap.
 *
 * The middleware reads the mode from `virtual:emdash/config` at module scope,
 * so each case loads a fresh module instance via `vi.resetModules()`.
 */
import { runInNewContext } from "node:vm";

import { describe, it, expect, vi } from "vitest";

import { getRequestContext } from "../../../src/request-context.js";

type Middleware = (context: unknown, next: () => Promise<Response>) => Promise<Response> | Response;

async function loadMiddleware(toolbar: unknown): Promise<Middleware> {
	vi.resetModules();
	vi.doMock("astro:middleware", () => ({
		defineMiddleware: (handler: unknown) => handler,
	}));
	vi.doMock("virtual:emdash/config", () => ({ default: { toolbar } }));
	const mod = await import("../../../src/astro/middleware/request-context.js");
	// eslint-disable-next-line typescript/no-unsafe-type-assertion -- test harness casts the middleware to a plain function
	return mod.default as unknown as Middleware;
}

function buildContext(opts: {
	pathname?: string;
	search?: string;
	user?: { id: string; role: number } | null;
	editCookie?: boolean;
	playground?: boolean;
}) {
	const url = new URL(`https://example.com${opts.pathname ?? "/blog"}${opts.search ?? ""}`);
	return {
		request: new Request(url),
		url,
		cache: { set: vi.fn() },
		cookies: {
			get: vi.fn((name: string) =>
				name === "emdash-edit-mode" && opts.editCookie ? { value: "true" } : undefined,
			),
			set: vi.fn(),
		},
		locals: { user: opts.user ?? null, __playgroundDb: opts.playground ? {} : undefined },
	};
}

const htmlResponse = () =>
	new Response("<html><body>hello</body></html>", {
		headers: { "content-type": "text/html" },
	});

const EDITOR = { id: "u1", role: 30 };

const HIDDEN_EDIT_TOOLBAR = /<div id="emdash-toolbar" data-edit-mode="true"[^>]* hidden>/;

describe("toolbar: server (default)", () => {
	it.each([
		{ base: "/", pathname: "/_emdash/admin" },
		{ base: "/cms/", pathname: "/cms/_emdash/admin" },
	])("leaves $pathname to the admin", async ({ base, pathname }) => {
		vi.stubEnv("BASE_URL", base);
		const onRequest = await loadMiddleware(undefined);

		const res = await onRequest(
			buildContext({ pathname, user: EDITOR, editCookie: true }),
			async () => htmlResponse(),
		);

		vi.unstubAllEnvs();
		expect(await res.text()).not.toContain("emdash-toolbar");
		expect(res.headers.get("Cache-Control")).toBeNull();
	});

	it("injects the toolbar for editors and leaves anonymous HTML untouched", async () => {
		const onRequest = await loadMiddleware(undefined);

		const editorRes = await onRequest(buildContext({ user: EDITOR }), async () => htmlResponse());
		expect(await editorRes.text()).toContain('id="emdash-toolbar"');
		expect(editorRes.headers.get("Cache-Control")).toBe("private, no-store");

		const anonRes = await onRequest(buildContext({}), async () => htmlResponse());
		const anonHtml = await anonRes.text();
		expect(anonHtml).not.toContain("emdash-toolbar");
		expect(anonRes.headers.get("Cache-Control")).toBeNull();
	});

	it("redirects non-editors away from _edit URLs", async () => {
		const onRequest = await loadMiddleware(undefined);
		const context = buildContext({ search: "?_edit=1&page=2" });
		const next = vi.fn(async () => htmlResponse());

		const res = await onRequest(context, next);

		expect(res.status).toBe(302);
		expect(res.headers.get("Location")).toBe("/blog?page=2");
		expect(res.headers.get("Cache-Control")).toBe("private, no-store");
		expect(context.cache.set).toHaveBeenCalledWith(false);
		expect(next).not.toHaveBeenCalled();
	});

	it.each([undefined, "client", false] as const)(
		"sets draft mode without edit mode for an editor's _edit URL in %s toolbar mode",
		async (toolbar) => {
			const onRequest = await loadMiddleware(toolbar);
			const context = buildContext({ user: EDITOR, search: "?_edit=1" });
			let requestContext: ReturnType<typeof getRequestContext> | undefined;

			await onRequest(context, async () => {
				requestContext = getRequestContext();
				return htmlResponse();
			});

			expect(requestContext).toMatchObject({ draftMode: true, editMode: false });
		},
	);
});

describe("toolbar: client", () => {
	it("injects the identical bootstrap into anonymous HTML without touching cache headers", async () => {
		const onRequest = await loadMiddleware("client");
		const context = buildContext({});
		const res = await onRequest(context, async () => htmlResponse());
		const html = await res.text();
		expect(html).toContain("emdash-toolbar-bootstrap");
		expect(html).not.toContain('id="emdash-toolbar"');
		expect(res.headers.get("Cache-Control")).toBeNull();
		// The response stays shareable — no route-cache opt-out.
		expect(context.cache.set).not.toHaveBeenCalled();
	});

	it("serves editors the same bootstrap variant when no _edit param is present", async () => {
		const onRequest = await loadMiddleware("client");

		const editorRes = await onRequest(buildContext({ user: EDITOR }), async () => htmlResponse());
		const anonRes = await onRequest(buildContext({}), async () => htmlResponse());

		// Byte-identical to the anonymous variant — this is what keeps shared
		// caches serving one entry for everyone.
		expect(await editorRes.text()).toBe(await anonRes.text());
		expect(editorRes.headers.get("Cache-Control")).toBeNull();
	});

	it("renders the full server toolbar for editors on _edit requests, uncacheable", async () => {
		const onRequest = await loadMiddleware("client");
		const context = buildContext({ user: EDITOR, search: "?_edit=1" });
		let requestContext: ReturnType<typeof getRequestContext> | undefined;
		const res = await onRequest(context, async () => {
			requestContext = getRequestContext();
			return htmlResponse();
		});
		const html = await res.text();
		expect(html).toContain('id="emdash-toolbar"');
		expect(res.headers.get("Cache-Control")).toBe("private, no-store");
		// _edit responses must never enter the shared route cache.
		expect(context.cache.set).toHaveBeenCalledWith(false);
		expect(requestContext).toMatchObject({ draftMode: true, editMode: false });
	});

	it("redirects non-editors on _edit URLs to the canonical URL without rendering", async () => {
		const onRequest = await loadMiddleware("client");
		const next = vi.fn(async () => htmlResponse());

		for (const user of [null, { id: "u2", role: 20 }]) {
			const context = buildContext({ user, search: "?_edit=1&page=2", pathname: "/blog" });
			const res = await onRequest(context, next);
			expect(res.status).toBe(302);
			expect(res.headers.get("Location")).toBe("/blog?page=2");
			// The redirect must not be stored either — a cached 302 would bounce
			// editors back to the canonical URL. Route-cache opt-out covers the
			// Workers Cache; the header covers header-following caches.
			expect(context.cache.set).toHaveBeenCalledWith(false);
			expect(res.headers.get("Cache-Control")).toBe("private, no-store");
		}
		expect(next).not.toHaveBeenCalled();
	});

	it("still injects the server toolbar for editors in active edit mode (cookie)", async () => {
		const onRequest = await loadMiddleware("client");
		const res = await onRequest(buildContext({ user: EDITOR, editCookie: true }), async () =>
			htmlResponse(),
		);
		expect(await res.text()).toContain('id="emdash-toolbar"');
		expect(res.headers.get("Cache-Control")).toBe("private, no-store");
	});

	it("serves the bootstrap variant for a stale edit cookie without a session", async () => {
		const onRequest = await loadMiddleware("client");
		const res = await onRequest(buildContext({ editCookie: true }), async () => htmlResponse());
		const html = await res.text();
		expect(html).toContain("emdash-toolbar-bootstrap");
		expect(html).not.toContain('id="emdash-toolbar"');
	});
});

describe("toolbar placement", () => {
	// Astro escapes only `&` and `"` in attribute values, so this alt text
	// reaches the page as written.
	const alt = "</body><img src=x onerror=alert(1)>";
	const content = `<!doctype html><html><head><title>Post</title></head><body><img src="/photo.jpg" alt="${alt}"><p>Post</p>`;
	// A script the page renders after its layout ends up after `</html>`.
	const end = "</body></html><script>1</script>";

	it.each([
		{ toolbar: "server", user: EDITOR, marker: 'id="emdash-toolbar"' },
		{ toolbar: "client", user: null, marker: "emdash-toolbar-bootstrap" },
	])(
		"$toolbar mode injects before the page's closing body tag, not into an attribute",
		async ({ toolbar, user, marker }) => {
			const onRequest = await loadMiddleware(toolbar);

			const res = await onRequest(
				buildContext({ user }),
				async () => new Response(content + end, { headers: { "content-type": "text/html" } }),
			);

			const html = await res.text();
			expect(html.slice(0, content.length)).toBe(content);
			expect(html.slice(content.length)).toContain(marker);
			expect(html.endsWith(end)).toBe(true);
		},
	);

	it.each([
		{ toolbar: "server", user: EDITOR },
		{ toolbar: "client", user: null },
	])(
		"$toolbar mode leaves an HTML fragment, such as a server island, untouched",
		async ({ toolbar, user }) => {
			const onRequest = await loadMiddleware(toolbar);
			const island = `<img src="/photo.jpg" alt="${alt}"><p>Island</p>`;

			const res = await onRequest(
				buildContext({ user }),
				async () => new Response(island, { headers: { "content-type": "text/html" } }),
			);

			expect(await res.text()).toBe(island);
		},
	);
});

describe("toolbar bootstrap script", () => {
	it("generates syntactically valid JavaScript", async () => {
		const { renderToolbarBootstrap } =
			await import("../../../src/visual-editing/toolbar-bootstrap.js");
		const html = renderToolbarBootstrap();
		// Index-based extraction (not regex): this parses our own generated
		// string with known fixed tags, not untrusted HTML.
		const open = html.indexOf("<script>");
		const close = html.lastIndexOf("</script>");
		expect(open).toBeGreaterThanOrEqual(0);
		expect(close).toBeGreaterThan(open);
		const script = html.slice(open + "<script>".length, close);
		expect(script.trim()).toBeTruthy();
		// Throws SyntaxError if the template literal produced broken JS.
		// eslint-disable-next-line typescript/no-implied-eval -- deliberate parse-only syntax check of generated script, never invoked
		expect(() => new Function(script)).not.toThrow();
	});

	it("renders controls from the editor's localized label payload", async () => {
		const { renderToolbarBootstrap } =
			await import("../../../src/visual-editing/toolbar-bootstrap.js");
		const html = renderToolbarBootstrap();
		const open = html.indexOf("<script>");
		const close = html.lastIndexOf("</script>");
		const script = html.slice(open + "<script>".length, close);
		const elements: Array<{
			tag: string;
			textContent?: string;
			title?: string;
			attributes: Record<string, string>;
			style: { cssText?: string };
			appendChild(child: unknown): void;
			addEventListener(): void;
			setAttribute(name: string, value: string): void;
		}> = [];
		const document = {
			getElementById: () => null,
			createElement: (tag: string) => {
				const element = {
					tag,
					attributes: {} as Record<string, string>,
					style: {},
					appendChild: () => {},
					addEventListener: () => {},
					setAttribute(name: string, value: string) {
						this.attributes[name] = value;
					},
				};
				elements.push(element);
				return element;
			},
			body: { appendChild: () => {} },
		};
		const stored = new Map([
			["emdash-editor", "1"],
			[
				"emdash-toolbar-labels",
				JSON.stringify({ editMode: "Editar", hideToolbar: "Ocultar barra" }),
			],
		]);

		runInNewContext(script, {
			document,
			localStorage: {
				getItem: (key: string) => stored.get(key) ?? null,
				setItem: () => {},
				removeItem: () => {},
			},
		});

		const buttons = elements.filter((element) => element.tag === "button");
		expect(buttons[0]?.textContent).toBe("Editar");
		expect(buttons[1]?.title).toBe("Ocultar barra");
		expect(buttons[1]?.attributes["aria-label"]).toBe("Ocultar barra");
		expect(html).not.toContain('editBtn.textContent = "Edit"');
		expect(html).not.toContain('closeBtn.title = "Hide toolbar"');
	});

	it("migrates browsers with the legacy editor flag to localized labels", async () => {
		const { renderToolbarBootstrap } =
			await import("../../../src/visual-editing/toolbar-bootstrap.js");
		const html = renderToolbarBootstrap();
		const open = html.indexOf("<script>");
		const close = html.lastIndexOf("</script>");
		const script = html.slice(open + "<script>".length, close);
		const buttons: Array<{ textContent?: string; title?: string }> = [];
		const document = {
			getElementById: () => null,
			createElement: (tag: string) => {
				const element = {
					style: {},
					appendChild: () => {},
					addEventListener: () => {},
					setAttribute: () => {},
				};
				if (tag === "button") buttons.push(element);
				return element;
			},
			body: { appendChild: () => {} },
		};
		const stored = new Map([["emdash-editor", "1"]]);

		runInNewContext(script, {
			document,
			localStorage: {
				getItem: (key: string) => stored.get(key) ?? null,
				setItem: (key: string, value: string) => stored.set(key, value),
				removeItem: () => {},
			},
			fetch: async () => ({
				ok: true,
				json: async () => ({ data: { editMode: "Editar", hideToolbar: "Ocultar barra" } }),
			}),
		});

		await vi.waitFor(() => expect(buttons).toHaveLength(2));
		expect(buttons[0]?.textContent).toBe("Editar");
		expect(buttons[1]?.title).toBe("Ocultar barra");
	});
});

describe("toolbar: false", () => {
	it("renders neither the toolbar nor the bootstrap for anyone", async () => {
		const onRequest = await loadMiddleware(false);

		for (const user of [null, EDITOR]) {
			const res = await onRequest(buildContext({ user }), async () => htmlResponse());
			const html = await res.text();
			expect(html).not.toContain("emdash-toolbar");
			expect(res.headers.get("Cache-Control")).toBeNull();
		}
	});

	it("does not add the toolbar in the Playground either", async () => {
		const onRequest = await loadMiddleware(false);
		const context = buildContext({ user: EDITOR, playground: true, editCookie: true });

		const res = await onRequest(context, async () => htmlResponse());

		expect(await res.text()).not.toContain("emdash-toolbar");
		expect(res.headers.get("Cache-Control")).toBe("private, no-store");
	});
});

describe("toolbar: Playground", () => {
	it("adds the toolbar hidden, for inline editing, while edit mode is on", async () => {
		const onRequest = await loadMiddleware(undefined);
		const context = buildContext({ user: EDITOR, playground: true, editCookie: true });

		const res = await onRequest(context, async () => htmlResponse());

		expect(await res.text()).toMatch(HIDDEN_EDIT_TOOLBAR);
		expect(res.headers.get("Cache-Control")).toBe("private, no-store");
		expect(context.cache.set).toHaveBeenCalledWith(false);
	});

	it("keeps draft mode active while edit mode is off", async () => {
		const onRequest = await loadMiddleware(undefined);
		const context = buildContext({ user: EDITOR, playground: true });
		let requestContext: ReturnType<typeof getRequestContext> | undefined;

		const res = await onRequest(context, async () => {
			requestContext = getRequestContext();
			return htmlResponse();
		});

		expect(await res.text()).not.toContain("emdash-toolbar");
		expect(requestContext).toMatchObject({ draftMode: true, editMode: false });
		expect(res.headers.get("Cache-Control")).toBe("private, no-store");
		expect(context.cache.set).toHaveBeenCalledWith(false);
	});
});

describe("toolbar: rewritten pages", () => {
	// Astro.rewrite() runs the middleware again for the target route inside the
	// original request, so the outer pass receives HTML the inner pass already
	// injected into.
	const rewriteTo404 = (onRequest: Middleware, context: ReturnType<typeof buildContext>) => () =>
		Promise.resolve(
			onRequest({ ...context, url: new URL("https://example.com/404") }, async () =>
				htmlResponse(),
			),
		);

	it("injects the editor toolbar once and keeps the page uncacheable", async () => {
		const onRequest = await loadMiddleware(undefined);
		const context = buildContext({ pathname: "/posts/missing", user: EDITOR });

		const res = await onRequest(context, rewriteTo404(onRequest, context));

		expect((await res.text()).match(/id="emdash-toolbar"/g)).toHaveLength(1);
		expect(res.headers.get("Cache-Control")).toBe("private, no-store");
	});

	it("injects the client bootstrap once", async () => {
		const onRequest = await loadMiddleware("client");
		const context = buildContext({ pathname: "/posts/missing" });

		const res = await onRequest(context, rewriteTo404(onRequest, context));

		expect((await res.text()).match(/<!-- EmDash Toolbar Bootstrap -->/g)).toHaveLength(1);
	});
});

describe("toolbar label module loading", () => {
	it("defers loading @emdash-cms/admin/locales/server until the toolbar is actually injected", async () => {
		let serverLocalesLoaded = false;
		const loadLabels = vi.fn(async () => ({
			publish: "Publish",
			publishing: "Publishing...",
			sessionExpired: "Session expired",
			refreshPage: "Refresh",
			publishFailed: "Publish failed",
			editMode: "Edit",
			openInAdmin: "Open in admin",
			hideToolbar: "Hide",
			draft: "Draft",
			published: "Published",
			unpublishedChanges: "Unpublished changes",
			unsaved: "Unsaved",
			saving: "Saving...",
			saved: "Saved",
			saveFailed: "Save failed",
		}));
		vi.resetModules();
		vi.doMock("astro:middleware", () => ({
			defineMiddleware: (handler: unknown) => handler,
		}));
		vi.doMock("virtual:emdash/config", () => ({ default: { toolbar: "server" } }));
		vi.doMock("@emdash-cms/admin/locales/server", () => {
			serverLocalesLoaded = true;
			return { loadVisualEditingToolbarLabels: loadLabels };
		});

		try {
			const mod = await import("../../../src/astro/middleware/request-context.js");
			// eslint-disable-next-line typescript/no-unsafe-type-assertion -- test harness casts the middleware to a plain function
			const onRequest = mod.default as unknown as Middleware;

			expect(serverLocalesLoaded).toBe(false);

			const anonRes = await onRequest(buildContext({}), async () => htmlResponse());
			expect(await anonRes.text()).not.toContain("emdash-toolbar");
			expect(serverLocalesLoaded).toBe(false);

			const jsonBody = JSON.stringify({ ok: true });
			const jsonRes = await onRequest(
				buildContext({ user: EDITOR }),
				async () =>
					new Response(jsonBody, {
						headers: { "content-type": "application/json" },
					}),
			);
			expect(await jsonRes.text()).toBe(jsonBody);
			expect(serverLocalesLoaded).toBe(false);

			const fragmentHtml = "<div>fragment without body</div>";
			const fragmentRes = await onRequest(
				buildContext({ user: EDITOR }),
				async () =>
					new Response(fragmentHtml, {
						headers: { "content-type": "text/html" },
					}),
			);
			expect(await fragmentRes.text()).toBe(fragmentHtml);
			expect(serverLocalesLoaded).toBe(false);

			const alreadyMarkedHtml =
				'<!doctype html><html><body><div id="emdash-toolbar"></div></body></html>';
			const markedCacheSet = vi.fn();
			const markedCtx = buildContext({ user: EDITOR });
			markedCtx.cache = { set: markedCacheSet };
			const markedRes = await onRequest(
				markedCtx,
				async () =>
					new Response(alreadyMarkedHtml, {
						headers: { "content-type": "text/html" },
					}),
			);
			expect(await markedRes.text()).toBe(alreadyMarkedHtml);
			expect(markedRes.headers.get("Cache-Control")).toBe("private, no-store");
			expect(markedCacheSet).toHaveBeenCalledWith(false);
			expect(serverLocalesLoaded).toBe(false);
			expect(loadLabels).not.toHaveBeenCalled();

			const editorRes = await onRequest(buildContext({ user: EDITOR }), async () => htmlResponse());
			expect(await editorRes.text()).toContain('id="emdash-toolbar"');
			expect(serverLocalesLoaded).toBe(true);
			expect(loadLabels).toHaveBeenCalledTimes(1);

			// A second pass over an already-marked response (e.g. rewrite to /404)
			// still skips label loading even after the module has been imported.
			const secondMarkedRes = await onRequest(
				buildContext({ user: EDITOR }),
				async () =>
					new Response(alreadyMarkedHtml, {
						headers: { "content-type": "text/html" },
					}),
			);
			expect(await secondMarkedRes.text()).toBe(alreadyMarkedHtml);
			expect(loadLabels).toHaveBeenCalledTimes(1);
		} finally {
			vi.doUnmock("@emdash-cms/admin/locales/server");
		}
	});
});
