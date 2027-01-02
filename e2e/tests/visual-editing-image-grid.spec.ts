import { test, expect } from "../fixtures";

test("image-field library keeps 30 thumbnails separated and selectable @image-grid-cross-engine", async ({
	page,
}) => {
	const count = 30;
	await page.goto("/_emdash/api/setup/dev-bypass?redirect=/");
	await page
		.context()
		.addCookies([{ name: "emdash-edit-mode", value: "true", domain: "localhost", path: "/" }]);
	await page.route("**/_emdash/api/content/**", (route) =>
		route.request().method() === "PUT"
			? route.fulfill({ json: { success: true, data: {} } })
			: route.continue(),
	);
	await page.route(
		(url) => url.pathname === "/_emdash/api/media",
		async (route) => {
			const response = await route.fetch();
			const json = (await response.json()) as {
				data: { items: Array<Record<string, unknown>> };
			};
			expect(json.data.items.length).toBeGreaterThan(0);
			const items = Array.from({ length: count }, (_, index) => ({
				...json.data.items[0],
				id: `grid-image-${index}`,
				filename: `grid-image-${index}.png`,
			}));
			await route.fulfill({ response, json: { ...json, data: { items, totalCount: count } } });
		},
	);

	await page.goto("/editorial-comments?slug=post-with-image");
	await page.locator("#featured-image").click();
	const popover = page.locator(".emdash-img-popover");
	await popover.getByRole("button", { name: "Replace", exact: true }).click();
	const grid = popover.locator(".emdash-img-grid");
	const thumbnails = grid.locator(".emdash-img-grid-item");
	await expect(thumbnails).toHaveCount(count);

	const boxes = await thumbnails.evaluateAll((items) =>
		items.map((item) => {
			const { top, bottom, width, height } = item.getBoundingClientRect();
			return { top, bottom, width, height };
		}),
	);
	for (const [index, box] of boxes.entries()) {
		expect(box.width).toBeGreaterThan(0);
		expect(Math.abs(box.height - box.width)).toBeLessThan(1);
		if (index >= 3) {
			expect(box.top, `thumbnail ${index} overlaps the previous row`).toBeGreaterThanOrEqual(
				boxes[index - 3]!.bottom,
			);
		}
	}

	const last = thumbnails.last();
	await last.scrollIntoViewIfNeeded();
	expect(await grid.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
	const save = page.waitForRequest(
		(request) =>
			request.method() === "PUT" && request.url().includes("/_emdash/api/content/posts/"),
	);
	await last.click();
	expect((await save).postDataJSON()).toMatchObject({
		data: { featured_image: { id: `grid-image-${count - 1}` } },
	});
	await expect(popover).toBeHidden();
});
