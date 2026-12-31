import { experimental_AstroContainer as AstroContainer } from "astro/container";
import { expect, it, vi } from "vitest";

const publishedAt = "2025-12-31T19:00:00.000Z";

vi.mock("../../src/query.js", () => ({
	getEmDashCollection: async () => ({
		entries: [
			{
				id: "new-year",
				data: {
					id: "01J00000000000000000000000",
					slug: "new-year",
					title: "New year",
					publishedAt,
				},
			},
		],
	}),
	getPublishedDates: async () => ({ dates: [publishedAt] }),
}));
vi.mock("../../src/settings/index.js", () => ({
	getSiteSettings: async () => ({ timezone: "Asia/Kolkata" }),
}));

import Archives from "../../src/components/widgets/Archives.astro";
import RecentPosts from "../../src/components/widgets/RecentPosts.astro";

it("archives a post under the month Recent Posts dates it", async () => {
	const container = await AstroContainer.create();
	const recent = await container.renderToString(RecentPosts, { props: { showDate: true } });
	const archives = await container.renderToString(Archives);

	expect(recent).toContain("January 1, 2026");
	expect(archives).toContain("January 2026");
	expect(archives).toContain('href="/archives/2026/01"');
});
