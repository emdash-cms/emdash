import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { TestServerContext } from "../server.js";
import { assertNodeVersion, createTestServer } from "../server.js";

/** Slugs with characters the segment-safe encoding keeps and `encodeURIComponent` escapes. */
const SLUGS = ["c++", "a:b", "user@host", "rock&roll"];

let ctx: TestServerContext;

beforeAll(async () => {
	assertNodeVersion();
	ctx = await createTestServer({ port: 4629 });
	for (const slug of SLUGS) {
		await ctx.client.create("posts", { data: { title: slug }, slug });
	}
});

afterAll(async () => {
	await ctx?.cleanup();
});

describe("EmDashClient paths", () => {
	it.each(SLUGS)("gets the post with slug %j by its slug", async (slug) => {
		const item = await ctx.client.get("posts", slug, { raw: true });
		expect(item.slug).toBe(slug);
	});

	it.each(SLUGS)("publishes the post with slug %j by its slug", async (slug) => {
		await ctx.client.publish("posts", slug);
		const item = await ctx.client.get("posts", slug, { raw: true });
		expect(item.status).toBe("published");
	});
});
