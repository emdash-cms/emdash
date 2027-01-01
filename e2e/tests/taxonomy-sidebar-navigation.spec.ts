import { test, expect } from "../fixtures";

test("taxonomy sidebar links preserve client navigation with a locale query", async ({
	admin,
	page,
	serverInfo,
}) => {
	await admin.devBypassAuth();
	await admin.goToContent("posts");
	await admin.waitForLoading();
	await page.getByRole("link", { name: "First Post", exact: true }).click();
	await expect(page).toHaveURL(/\/content\/posts\/[^/?]+\?locale=en$/);

	const sidebar = page.locator('aside[aria-label="Admin navigation"]');
	await sidebar.evaluate((element) => {
		element.setAttribute("data-e2e-sidebar-identity", "preserved");
	});
	const documentRequests: string[] = [];
	page.on("request", (request) => {
		if (request.resourceType() === "document") documentRequests.push(request.url());
	});

	for (const [path, label, heading] of [
		["/taxonomies/category?locale=en", "Categories", "Categories"],
		["/taxonomies/tag?locale=en", "Tags", "Tags"],
		["/taxonomies/category?locale=en", "Categories", "Categories"],
		["/media", "Media", "Media Library"],
		["/taxonomies/tag", "Tags", "Tags"],
	] as const) {
		await sidebar.getByRole("link", { name: label, exact: true }).click();
		await expect(page).toHaveURL(`${serverInfo.baseUrl}/_emdash/admin${path}`);
		await expect(page.getByRole("heading", { name: heading, exact: true })).toBeVisible();
		expect(documentRequests).toEqual([]);
		await expect(sidebar).toHaveAttribute("data-e2e-sidebar-identity", "preserved");
	}
});
