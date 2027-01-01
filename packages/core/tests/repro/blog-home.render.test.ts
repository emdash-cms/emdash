import { experimental_AstroContainer as AstroContainer } from "astro/container";
import { describe, expect, test, vi } from "vitest";

import CloudflareHome from "../../../../templates/blog-cloudflare/src/pages/index.astro";
import NodeHome from "../../../../templates/blog/src/pages/index.astro";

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

const feed = vi.hoisted(() => ({ count: 0, imageAt: 0 }));

vi.mock("emdash", () => ({
	getEmDashCollection: async () => ({
		entries: Array.from({ length: feed.count }, (_, i) => ({
			id: `post-${i + 1}`,
			data: {
				id: String(i + 1),
				title: `Post ${i + 1}`,
				content: [],
				featured_image: i + 1 === feed.imageAt ? { src: "/cover.jpg", alt: "Cover" } : null,
			},
			edit: {},
		})),
		cacheHint: {},
	}),
	getTermsForEntries: async () => new Map(),
	getSiteSettings: async () => ({}),
}));

describe.each([
	["Node", NodeHome],
	["Cloudflare", CloudflareHome],
] as const)("%s blog home", (_name, page) => {
	test.each([
		{ count: 6, imageAt: 0, shown: 6, viewAll: false },
		{ count: 7, imageAt: 0, shown: 6, viewAll: true },
		{ count: 7, imageAt: 7, shown: 7, viewAll: false },
		{ count: 8, imageAt: 1, shown: 7, viewAll: true },
		{ count: 8, imageAt: 8, shown: 6, viewAll: true },
	])(
		"shows the archive link only for overflow ($count posts, image at $imageAt)",
		async ({ count, imageAt, shown, viewAll }) => {
			feed.count = count;
			feed.imageAt = imageAt;
			const container = await AstroContainer.create();
			const html = await container.renderToString(page);
			expect(html.match(/<article\b/g)).toHaveLength(shown);
			expect(html.includes('href="/posts"')).toBe(viewAll);
		},
	);
});
