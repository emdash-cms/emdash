import { test, expect } from "../fixtures";

const slug = `trash_slug_${Date.now()}`;

test("saves a title-filled entry when its generated slug is held by trash", async ({
	admin,
	serverInfo,
}) => {
	await admin.devBypassAuth();
	const headers = {
		"Content-Type": "application/json",
		Authorization: `Bearer ${serverInfo.token}`,
		"X-EmDash-Request": "1",
		Origin: serverInfo.baseUrl,
	};
	const api = (path: string) => `${serverInfo.baseUrl}/_emdash/api${path}`;

	const collection = await fetch(api("/schema/collections"), {
		method: "POST",
		headers,
		body: JSON.stringify({
			slug,
			label: "Opening hours",
			labelSingular: "Opening hours entry",
			routable: true,
		}),
	});
	expect(collection.ok).toBeTruthy();

	try {
		const field = await fetch(api(`/schema/collections/${slug}/fields`), {
			method: "POST",
			headers,
			body: JSON.stringify({ slug: "title", type: "string", label: "Title", required: true }),
		});
		expect(field.ok).toBeTruthy();

		const oldEntry = await fetch(api(`/content/${slug}`), {
			method: "POST",
			headers,
			body: JSON.stringify({
				data: { title: "Year-end opening hours" },
				slug: "year-end-opening-hours",
			}),
		});
		expect(oldEntry.ok).toBeTruthy();
		const oldJson = (await oldEntry.json()) as { data?: { item?: { id?: string }; id?: string } };
		const oldId = oldJson.data?.item?.id ?? oldJson.data?.id;
		expect(oldId).toBeTruthy();

		const trashed = await fetch(api(`/content/${slug}/${oldId}`), {
			method: "DELETE",
			headers,
		});
		expect(trashed.ok).toBeTruthy();

		await admin.goToNewContent(slug);
		await admin.waitForLoading();
		await admin.page.locator("#field-title").fill("Year-end opening hours");
		await expect(admin.page.getByRole("textbox", { name: "Slug" })).toHaveValue(
			"year-end-opening-hours",
		);
		await admin.page.locator('form button[type="submit"]').first().click();

		await expect(admin.page.getByRole("textbox", { name: "Slug" })).toHaveValue(
			"year-end-opening-hours-1",
			{ timeout: 10000 },
		);
		const restored = await fetch(api(`/content/${slug}/${oldId}/restore`), {
			method: "POST",
			headers,
		});
		expect(restored.ok).toBeTruthy();
		expect(await restored.json()).toMatchObject({
			data: { item: { id: oldId, slug: "year-end-opening-hours" } },
		});
	} finally {
		const removed = await fetch(api(`/schema/collections/${slug}?force=true`), {
			method: "DELETE",
			headers,
		});
		expect(removed.ok).toBeTruthy();
	}
});
