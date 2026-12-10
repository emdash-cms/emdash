import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { apiPath, encodePathSegment } from "../../../src/utils/api-path.js";
import type { TestServerContext } from "../server.js";
import { assertNodeVersion, createTestServer } from "../server.js";

/** Slugs with each character the segment-safe encoding keeps and `encodeURIComponent` escapes. */
const SLUGS = ["c++", "a:b", "user@host", "a,b", "a=b", "a;b", "rock&roll", "us$"];

let ctx: TestServerContext;

function request(path: string, init: RequestInit = {}) {
	return fetch(`${ctx.baseUrl}${path}`, {
		...init,
		headers: {
			Authorization: `Bearer ${ctx.token}`,
			"Content-Type": "application/json",
			"X-EmDash-Request": "1",
		},
	});
}

beforeAll(async () => {
	assertNodeVersion();
	ctx = await createTestServer({ port: 4628 });
	for (const slug of SLUGS) {
		const response = await request("/_emdash/api/taxonomies/tag/terms", {
			method: "POST",
			body: JSON.stringify({ slug, label: slug }),
		});
		expect(response.status, slug).toBe(201);
	}
});

afterAll(async () => {
	await ctx?.cleanup();
});

describe("term slugs in API paths", () => {
	it.each(SLUGS)("leaves %j as it is in the path segment", (slug) => {
		expect(encodePathSegment(slug)).toBe(slug);
		expect(encodePathSegment(slug)).not.toBe(encodeURIComponent(slug));
	});

	it.each(SLUGS)("reaches the term route as %j", async (slug) => {
		const path = apiPath`/_emdash/api/taxonomies/${"tag"}/terms/${slug}`;
		const response = await request(String(path));
		expect(response.status).toBe(200);
		const body = (await response.json()) as { data: { term: { slug: string } } };
		expect(body.data.term.slug).toBe(slug);
	});
});

/**
 * Astro decodes the request path with repeated `decodeURI` and routes do not decode their
 * params further, so these values do not arrive as written. Each still occupies one segment
 * and reaches the term route; the not-found message echoes the slug the route received.
 */
const RECEIVED_AS: [string, string][] = [
	["a/b", "a%2Fb"],
	["a?b#c", "a%3Fb%23c"],
	["%41", "A"],
	["%2e%2e", ".."],
];

describe("identifiers Astro decodes differently", () => {
	it.each(RECEIVED_AS)("%j reaches the term route as %j", async (slug, received) => {
		const path = apiPath`/_emdash/api/taxonomies/${"tag"}/terms/${slug}`;
		const response = await request(String(path));
		expect(response.status).toBe(404);
		const body = (await response.json()) as { error: { code: string; message: string } };
		expect(body.error.code).toBe("NOT_FOUND");
		expect(body.error.message).toBe(`Term '${received}' not found in taxonomy 'tag'`);
	});
});
