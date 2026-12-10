import { test, expect } from "../fixtures";

test("View Live keeps a saved code block when editing is disabled or reloaded", async ({
	admin,
	page,
	browser,
	serverInfo,
}) => {
	await admin.devBypassAuth();
	const headers = { Authorization: `Bearer ${serverInfo.token}`, "X-EmDash-Request": "1" };
	const slug = `code-preview-${crypto.randomUUID().slice(0, 8)}`;
	const paragraph = {
		_type: "block",
		_key: "intro",
		style: "normal",
		markDefs: [],
		children: [
			{ _type: "span", _key: "intro-text", text: "A saved draft code example.", marks: [] },
		],
	};
	const created = await page.request.post("/_emdash/api/content/posts", {
		headers,
		data: { slug, data: { title: "Code block preview", body: [paragraph] } },
	});
	expect(created.ok(), await created.text()).toBe(true);
	const id = (await created.json()).data.item.id;
	try {
		const published = await page.request.post(`/_emdash/api/content/posts/${id}/publish`, {
			headers,
			data: {},
		});
		expect(published.ok(), await published.text()).toBe(true);
		await page
			.context()
			.addCookies([{ name: "emdash-edit-mode", value: "true", domain: "localhost", path: "/" }]);
		await page.goto(`/posts/${slug}`);
		const saved = await page.request.put(`/_emdash/api/content/posts/${id}`, {
			headers,
			data: {
				data: {
					body: [
						paragraph,
						{
							_type: "code",
							_key: "example",
							language: "javascript",
							code: 'console.log("Draft code stays visible");',
						},
					],
				},
			},
		});
		expect(saved.ok(), await saved.text()).toBe(true);
		await page.reload();
		await expect(page.locator("pre")).toContainText("Draft code stays visible");
		await page.locator(".emdash-tb-toggle").click();
		await expect(page.locator("#emdash-toolbar")).toHaveAttribute("data-edit-mode", "false");
		await expect(page).toHaveURL(new RegExp(`/posts/${slug}\\?_edit=1$`));
		await expect(page.locator("#emdash-tb-status")).toHaveText("Draft");
		if (process.env.EMDASH_PREVIEW_SCREENSHOT) {
			await page.screenshot({ path: process.env.EMDASH_PREVIEW_SCREENSHOT, fullPage: true });
		}
		await expect(page.locator("pre")).toContainText("Draft code stays visible");
		await page.reload();
		await expect(page.locator("pre")).toContainText("Draft code stays visible");
		await expect(page.locator("[data-emdash-ref]")).toHaveCount(0);

		const visitor = await browser.newContext();
		try {
			const publicPage = await visitor.newPage();
			await publicPage.goto(`${serverInfo.baseUrl}/posts/${slug}`);
			await expect(publicPage.locator("pre")).toHaveCount(0);
		} finally {
			await visitor.close();
		}
	} finally {
		await page.request.delete(`/_emdash/api/content/posts/${id}`, { headers });
	}
});
