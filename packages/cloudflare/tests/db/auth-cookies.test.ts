/**
 * The preview and playground cookies are `__Host-` prefixed on HTTPS, and a
 * browser holding them under their old, unprefixed names keeps its session.
 */

import { afterEach, describe, expect, it, vi } from "vitest";

const { fakeEnv } = vi.hoisted(() => ({ fakeEnv: {} as Record<string, unknown> }));

vi.mock("astro:middleware", () => ({ defineMiddleware: <T>(fn: T) => fn }));
vi.mock("cloudflare:workers", () => ({ env: fakeEnv }));
vi.mock("virtual:emdash/config", () => ({
	default: { database: { config: { binding: "PLAYGROUND_DB" } } },
}));
vi.mock("virtual:emdash/object-cache", () => ({}));

import { signPreviewUrl } from "../../src/db/do-preview-sign.js";
import { createPreviewMiddleware } from "../../src/db/do-preview.js";
import { onRequest as playground } from "../../src/db/playground-middleware.js";

const SECRET = "secret";

/** A cookie jar holding `held` from the request, recording what the response sets. */
function browser(held: Record<string, string> = {}) {
	const set = new Map<string, { value: string; options: Record<string, unknown> }>();
	const cookies = {
		get: (name: string) => {
			const value = set.get(name)?.value ?? held[name];
			return value === undefined ? undefined : { value };
		},
		set: (name: string, value: string, options: Record<string, unknown>) =>
			set.set(name, { value, options }),
		delete: () => undefined,
	};
	return { set, cookies };
}

function context(url: string, cookies: ReturnType<typeof browser>["cookies"], method = "GET") {
	const request = new Request(url, { method });
	return {
		url: new URL(url),
		request,
		cookies,
		locals: {},
		redirect: (location: string) =>
			new Response(null, { status: 302, headers: { Location: location } }),
	};
}

function usePreviewSessions() {
	const opened: string[] = [];
	fakeEnv.PREVIEW_DB = {
		idFromName: (name: string) => {
			opened.push(name);
			return name;
		},
		get: () => ({
			populateFromSnapshot: async () => ({ generatedAt: "2026-01-01T00:00:00.000Z" }),
			getSnapshotMeta: async () => ({ generatedAt: "2026-01-01T00:00:00.000Z" }),
			query: async () => ({ rows: [] }),
		}),
	};
	return opened;
}

async function runPreview(url: string, held: Record<string, string>) {
	const jar = browser(held);
	const middleware = createPreviewMiddleware({ binding: "PREVIEW_DB", secret: SECRET });
	// eslint-disable-next-line typescript/no-unsafe-type-assertion -- the parts of an Astro context the middleware reads
	const response = (await middleware(
		context(url, jar.cookies) as never,
		async () => new Response("page"),
	)) as Response;
	return { response, set: jar.set };
}

async function runPlayground(url: string, held: Record<string, string>) {
	const jar = browser(held);
	const response = await (playground as (ctx: unknown, next: unknown) => Promise<Response>)(
		context(url, jar.cookies),
		async () => new Response("page"),
	);
	return { response, set: jar.set };
}

const HOST_ATTRIBUTES = { path: "/", secure: true, httpOnly: true, sameSite: "lax" };

describe("preview cookies", () => {
	afterEach(() => {
		delete fakeEnv.PREVIEW_DB;
	});

	it("sets the session and signed-params cookies under __Host- on HTTPS", async () => {
		usePreviewSessions();
		const signed = await signPreviewUrl("https://preview.test/", "https://site.test", SECRET);

		const { set } = await runPreview(signed, {});

		expect([...set.keys()].toSorted()).toEqual([
			"__Host-emdash_preview",
			"__Host-emdash_preview_params",
		]);
		for (const cookie of set.values()) {
			expect(cookie.options).toMatchObject(HOST_ATTRIBUTES);
			expect(cookie.options.domain).toBeUndefined();
		}
	});

	it("keeps a preview session held under the old cookie name", async () => {
		const opened = usePreviewSessions();

		const { response } = await runPreview("https://preview.test/", { emdash_preview: "token-1" });

		expect(await response.text()).toContain("page");
		expect(opened).toEqual(["token-1"]);
		expect((await runPreview("https://preview.test/", {})).response.status).toBe(400);
	});

	it("reloads from signed params held under the old cookie name", async () => {
		usePreviewSessions();
		const params = encodeURIComponent("https://site.test\n123\nabc");

		const { response } = await runPreview("https://preview.test/_preview/reload", {
			emdash_preview_params: params,
		});

		expect(response.headers.get("Location")).toBe(
			"/?source=https%3A%2F%2Fsite.test&exp=123&sig=abc",
		);
		const fresh = await runPreview("https://preview.test/_preview/reload", {});
		expect(fresh.response.headers.get("Location")).toBe("/");
	});
});

describe("early responses that set an auth cookie", () => {
	afterEach(() => {
		delete fakeEnv.PREVIEW_DB;
	});

	it("sends the playground loading page private, no-store", async () => {
		const { response } = await runPlayground("https://playground.test/playground", {});

		expect(response.headers.get("Cache-Control")).toBe("private, no-store");
	});

	it("sends the redirect after a signed preview link private, no-store", async () => {
		usePreviewSessions();
		const signed = await signPreviewUrl("https://preview.test/", "https://site.test", SECRET);

		const { response } = await runPreview(signed, {});

		expect(response.status).toBe(302);
		expect(response.headers.get("Cache-Control")).toBe("private, no-store");
	});

	it("sends the preview reload redirect private, no-store", async () => {
		const { response } = await runPreview("https://preview.test/_preview/reload", {});

		expect(response.headers.get("Cache-Control")).toBe("private, no-store");
	});

	it("leaves a response the rest of the chain rendered alone", async () => {
		usePreviewSessions();

		const { response } = await runPreview("https://preview.test/", { emdash_preview: "token-1" });

		expect(response.headers.get("Cache-Control")).toBeNull();
	});
});

describe("playground cookie", () => {
	it("sets the playground session cookie under __Host- on HTTPS", async () => {
		const { set } = await runPlayground("https://playground.test/playground", {});

		expect([...set.keys()]).toEqual(["__Host-emdash_playground"]);
		expect(set.get("__Host-emdash_playground")?.options).toMatchObject(HOST_ATTRIBUTES);
	});

	it("keeps a playground session held under the old cookie name", async () => {
		const { set } = await runPlayground("https://playground.test/playground", {
			emdash_playground: "token-1",
		});

		expect([...set.keys()]).toEqual([]);
	});

	it("keeps the unprefixed name over HTTP", async () => {
		const { set } = await runPlayground("http://localhost:4321/playground", {});

		expect([...set.keys()]).toEqual(["emdash_playground"]);
		expect(set.get("emdash_playground")?.options).toMatchObject({ path: "/", secure: false });
	});
});
