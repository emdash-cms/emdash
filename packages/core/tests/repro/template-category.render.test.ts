import { experimental_AstroContainer as AstroContainer } from "astro/container";
import { describe, expect, test, vi } from "vitest";

import BlogCloudflare from "../../../../templates/blog-cloudflare/src/pages/category/[slug].astro";
import Blog from "../../../../templates/blog/src/pages/category/[slug].astro";
import StarterCloudflare from "../../../../templates/starter-cloudflare/src/pages/category/[slug].astro";
import Starter from "../../../../templates/starter/src/pages/category/[slug].astro";
import NotFound from "./fixtures/NotFound.astro";

const layout = vi.hoisted(() => async () => {
	const { createComponent, render, renderSlot } = await import("astro/runtime/server/index.js");
	return {
		default: createComponent(
			(result, _props, slots) => render`${renderSlot(result, slots.default)}`,
		),
	};
});
vi.mock("../../../../templates/blog/src/layouts/Base.astro", layout);
vi.mock("../../../../templates/blog-cloudflare/src/layouts/Base.astro", layout);
vi.mock("../../../../templates/starter/src/layouts/Base.astro", layout);
vi.mock("../../../../templates/starter-cloudflare/src/layouts/Base.astro", layout);

vi.mock("emdash", async () => ({
	decodeSlug: (await import("../../src/utils/slugify.js")).decodeSlug,
	getTaxonomyTermsWithCacheHint: async () => ({
		data: [
			{ slug: "news", label: "News", children: [] },
			{
				slug: "travel",
				label: "Travel",
				children: [
					{
						slug: "france",
						label: "France",
						children: [{ slug: "paris", label: "Paris", children: [] }],
					},
				],
			},
		],
		cacheHint: {},
	}),
	getEmDashCollection: async (_collection: string, { where }: { where: { category: string } }) => ({
		entries: [
			{
				id: "story",
				data: { id: "1", title: `Story in ${where.category}`, content: [] },
				edit: {},
			},
		],
		cacheHint: {},
		nextCursor: "more",
	}),
	getTermsForEntries: async () => new Map(),
}));

describe.each([
	["blog", Blog],
	["blog-cloudflare", BlogCloudflare],
	["starter", Starter],
	["starter-cloudflare", StarterCloudflare],
] as const)("%s category archive", (_name, page) => {
	test.each(["Travel", "France", "Paris"])(
		"renders %s with its own posts and pagination",
		async (label) => {
			const slug = label.toLowerCase();
			const container = await AstroContainer.create();
			container.insertPageRoute("/404", NotFound);
			const response = await container.renderToResponse(page, {
				params: { slug },
				request: new Request(`http://localhost/category/${slug}?cursor=previous`),
			});
			expect(response.status).toBe(200);
			const html = await response.text();
			expect(html).toMatch(new RegExp(`<h1[^>]*>\\s*${label}\\s*</h1>`));
			expect(html).toContain(`Story in ${slug}`);
			expect(html).toContain(`href="/category/${slug}"`);
			expect(html).toContain(`href="/category/${slug}?cursor=more"`);
		},
	);

	test("returns 404 for an unknown category", async () => {
		const container = await AstroContainer.create();
		container.insertPageRoute("/404", NotFound);
		const response = await container.renderToResponse(page, { params: { slug: "missing" } });
		expect(response.status).toBe(404);
	});
});
