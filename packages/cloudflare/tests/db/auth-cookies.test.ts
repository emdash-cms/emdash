/**
 * The preview and playground cookies are `__Host-` prefixed on HTTPS, and on
 * HTTPS only the prefixed names are read.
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

	it("on HTTPS uses a preview session under its __Host- name only", async () => {
		const opened = usePreviewSessions();

		const { response } = await runPreview("https://preview.test/", {
			"__Host-emdash_preview": "token-1",
		});

		expect(await response.text()).toContain("page");
		expect(opened).toEqual(["token-1"]);
		const old = await runPreview("https://preview.test/", { emdash_preview: "token-2" });
		expect(old.response.status).toBe(400);
		expect(opened).toEqual(["token-1"]);
	});

	it("on HTTPS reloads from signed params under their __Host- name only", async () => {
		usePreviewSessions();
		const params = encodeURIComponent("https://site.test\n123\nabc");

		const { response } = await runPreview("https://preview.test/_preview/reload", {
			"__Host-emdash_preview_params": params,
		});

		expect(response.headers.get("Location")).toBe(
			"/?source=https%3A%2F%2Fsite.test&exp=123&sig=abc",
		);
		const old = await runPreview("https://preview.test/_preview/reload", {
			emdash_preview_params: params,
		});
		expect(old.response.headers.get("Location")).toBe("/");
	});
});

describe("playground cookie", () => {
	it("sets the playground session cookie under __Host- on HTTPS", async () => {
		const { set } = await runPlayground("https://playground.test/playground", {});

		expect([...set.keys()]).toEqual(["__Host-emdash_playground"]);
		expect(set.get("__Host-emdash_playground")?.options).toMatchObject(HOST_ATTRIBUTES);
	});

	it("on HTTPS keeps a playground session under its __Host- name only", async () => {
		const kept = await runPlayground("https://playground.test/playground", {
			"__Host-emdash_playground": "token-1",
		});
		expect([...kept.set.keys()]).toEqual([]);

		const old = await runPlayground("https://playground.test/playground", {
			emdash_playground: "token-1",
		});
		expect(old.set.get("__Host-emdash_playground")?.value).not.toBe("token-1");
	});

	it("keeps the unprefixed name over HTTP", async () => {
		const { set } = await runPlayground("http://localhost:4321/playground", {});

		expect([...set.keys()]).toEqual(["emdash_playground"]);
		expect(set.get("emdash_playground")?.options).toMatchObject({ path: "/", secure: false });
	});
});
