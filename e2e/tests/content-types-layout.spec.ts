/**
 * Arranging a collection's editor layout in Content Types: each change saves one collection
 * update, and the content editor shows the fields where the layout puts them. The test creates its
 * own collection through the schema API.
 */

import type { Page } from "@playwright/test";

import { test, expect } from "../fixtures";

async function createCollection(page: Page, serverInfo: { token: string; baseUrl: string }) {
	const collection = `arranged_${crypto.randomUUID().slice(0, 8)}`;
	const headers = {
		Authorization: `Bearer ${serverInfo.token}`,
		"X-EmDash-Request": "1",
		Origin: serverInfo.baseUrl,
	};
	const create = async (url: string, body: unknown) => {
		const response = await page.request.post(url, { headers, data: body });
		expect(response.ok(), `${url}: ${await response.text()}`).toBe(true);
	};
	await create("/_emdash/api/schema/collections", {
		slug: collection,
		label: "Arranged Pages",
		labelSingular: "Arranged Page",
		supports: ["drafts"],
		routable: false,
	});
	const cleanup = async () => {
		const response = await page.request.delete(
			`/_emdash/api/schema/collections/${collection}?force=true`,
			{ headers },
		);
		expect(response.ok(), await response.text()).toBe(true);
	};
	try {
		for (const field of [
			{ slug: "title", label: "Title", type: "string" },
			{ slug: "excerpt", label: "Excerpt", type: "text" },
			{ slug: "content", label: "Content", type: "portableText" },
			{ slug: "client", label: "Client", type: "string" },
			{ slug: "sku", label: "SKU", type: "string" },
			{ slug: "featured", label: "Featured", type: "boolean" },
		]) {
			await create(`/_emdash/api/schema/collections/${collection}/fields`, field);
		}
	} catch (error) {
		await cleanup();
		throw error;
	}
	const read = async () => {
		const response = await page.request.get(`/_emdash/api/schema/collections/${collection}`, {
			headers,
		});
		const body = await response.json();
		return {
			editorLayout: body.data.item.editorLayout,
			fields: (
				await (
					await page.request.get(`/_emdash/api/schema/collections/${collection}/fields`, {
						headers,
					})
				).json()
			).data.items.map((field: { slug: string }) => field.slug),
		};
	};
	return { collection, cleanup, read };
}

test.describe("Content Types editor layout", () => {
	test.beforeEach(async ({ admin }) => {
		await admin.devBypassAuth();
		await admin.dismissOnboardingModal();
	});

	test("arranges the editor layout, and the editor shows each field where it was put", async ({
		admin,
		page,
		serverInfo,
	}) => {
		const setup = await createCollection(page, serverInfo);
		try {
			await admin.goto(`/content-types/${setup.collection}`);
			await admin.waitForShell();
			const header = page.getByRole("region", { name: "Header" });
			const panel = page.getByRole("region", { name: "Settings panel" });
			await expect(header.getByText("Excerpt", { exact: true })).toBeVisible();

			const saved = () =>
				page.waitForResponse(
					(response) =>
						response.request().method() === "PUT" &&
						response.url().endsWith(`/schema/collections/${setup.collection}`),
				);

			// Client sits second on the page; five steps up land it after Excerpt in the header.
			let save = saved();
			await page.getByRole("button", { name: "Move Client", exact: true }).focus();
			await page.keyboard.press("Space");
			await expect(page.getByText("Picked up Client.")).toBeAttached();
			for (let step = 0; step < 5; step++) await page.keyboard.press("ArrowUp");
			await expect(page.getByText("Header, position 3 of 6")).toBeAttached();
			await page.keyboard.press("Space");
			expect((await save).ok()).toBe(true);
			await expect(page.getByText("Moved Client to Header, position 3 of 6.")).toBeAttached();

			save = saved();
			await page.getByRole("button", { name: "Show Featured in" }).click();
			await page.getByRole("menuitemradio", { name: "Settings panel" }).click();
			expect((await save).ok()).toBe(true);

			save = saved();
			await page.getByRole("button", { name: "Show SKU in" }).click();
			await page.getByRole("menuitemradio", { name: "Settings panel" }).click();
			expect((await save).ok()).toBe(true);

			save = saved();
			await page.getByRole("button", { name: "Show SKU in" }).click();
			await page.getByRole("menuitem", { name: "Group" }).click();
			await page.getByRole("menuitem", { name: "New group…" }).click();
			const dialog = page.getByRole("dialog", { name: "New group" });
			await dialog.getByLabel("Label").fill("Inventory");
			await dialog.getByRole("button", { name: "Add group" }).click();
			expect((await save).ok()).toBe(true);
			await expect(panel.getByRole("heading", { name: "Inventory" })).toBeVisible();

			save = saved();
			await page.getByRole("button", { name: "Actions for Reading time" }).click();
			await page.getByRole("menuitem", { name: "Remove from header" }).click();
			expect((await save).ok()).toBe(true);

			const stored = await setup.read();
			expect(stored.editorLayout).toEqual({
				header: ["title", "excerpt", "client", "bylines", "publishedAt"],
				page: ["content"],
				panel: ["featured", { id: "inventory", label: "Inventory", fields: ["sku"] }],
			});
			expect(stored.fields).toEqual(["title", "excerpt", "content", "client", "sku", "featured"]);

			await page.reload();
			await admin.waitForShell();
			await expect(header.getByText("Client", { exact: true })).toBeVisible();
			await expect(header.getByText("Reading time")).toHaveCount(0);

			await admin.goToNewContent(setup.collection);
			await expect(
				page.locator('[data-emdash-editor-header] [data-editorial-field="client"]'),
			).toBeVisible();
			await expect(
				page.locator('[data-settings-section="details"] [data-editorial-field="featured"]'),
			).toBeVisible();
			await expect(
				page.locator('[data-settings-section="group:inventory"] [data-editorial-field="sku"]'),
			).toBeVisible();
		} finally {
			await setup.cleanup();
		}
	});
});
