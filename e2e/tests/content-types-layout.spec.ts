/**
 * Arranging a collection's editor layout in Content Types: each change saves one collection
 * update, and the content editor shows the fields where the layout puts them. The test creates its
 * own collection through the schema API.
 */

import type { Locator, Page } from "@playwright/test";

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
	const addField = (field: { slug: string; label: string; type: string }) =>
		create(`/_emdash/api/schema/collections/${collection}/fields`, field);
	const deleteField = async (slug: string) => {
		const response = await page.request.delete(
			`/_emdash/api/schema/collections/${collection}/fields/${slug}`,
			{ headers },
		);
		expect(response.ok(), await response.text()).toBe(true);
	};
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
			await addField(field);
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
	const setLayout = async (editorLayout: unknown) => {
		const response = await page.request.put(`/_emdash/api/schema/collections/${collection}`, {
			headers,
			data: { editorLayout },
		});
		expect(response.ok(), await response.text()).toBe(true);
	};
	return { collection, cleanup, read, addField, deleteField, setLayout };
}

/** Waits for the collection update that a change in Content Types sends. */
function saved(page: Page, collection: string) {
	return page.waitForResponse(
		(response) =>
			response.request().method() === "PUT" &&
			response.url().endsWith(`/schema/collections/${collection}`),
	);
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

			// Client sits second on the page; five steps up land it after Excerpt in the header.
			let save = saved(page, setup.collection);
			await page.getByRole("button", { name: "Move Client", exact: true }).focus();
			await page.keyboard.press("Space");
			await expect(page.getByText("Picked up Client.")).toBeAttached();
			// The keyboard sensor starts listening for arrow keys a task after the pickup.
			await page.evaluate(() => new Promise((resolve) => setTimeout(resolve)));
			for (let step = 0; step < 5; step++) await page.keyboard.press("ArrowUp");
			await expect(page.getByText("Header, position 3 of 6")).toBeAttached();
			await page.keyboard.press("Space");
			expect((await save).ok()).toBe(true);
			await expect(page.getByText("Moved Client to Header, position 3 of 6.")).toBeAttached();

			save = saved(page, setup.collection);
			await page.getByRole("button", { name: "Show Featured in" }).click();
			await page.getByRole("menuitemradio", { name: "Settings panel" }).click();
			expect((await save).ok()).toBe(true);

			save = saved(page, setup.collection);
			await page.getByRole("button", { name: "Show SKU in" }).click();
			await page.getByRole("menuitemradio", { name: "Settings panel" }).click();
			expect((await save).ok()).toBe(true);

			save = saved(page, setup.collection);
			await page.getByRole("button", { name: "Show SKU in" }).click();
			await page.getByRole("menuitem", { name: "Group" }).click();
			await page.getByRole("menuitem", { name: "New group…" }).click();
			const dialog = page.getByRole("dialog", { name: "New group" });
			await dialog.getByLabel("Label").fill("Inventory");
			await dialog.getByRole("button", { name: "Add group" }).click();
			expect((await save).ok()).toBe(true);
			await expect(panel.getByRole("heading", { name: "Inventory" })).toBeVisible();

			save = saved(page, setup.collection);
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

	test("gives the server's reason for a header part that doesn't show, and keeps the part when the header changes", async ({
		admin,
		page,
		serverInfo,
	}) => {
		const setup = await createCollection(page, serverInfo);
		try {
			await setup.setLayout({ header: ["title", "terms:missing", "excerpt"] });
			await admin.goto(`/content-types/${setup.collection}`);
			await admin.waitForShell();
			const header = page.getByRole("region", { name: "Header" });
			await expect(header.getByText('There is no taxonomy named "missing"')).toBeVisible();

			const save = saved(page, setup.collection);
			await page.getByRole("button", { name: "Show Client in" }).click();
			await page.getByRole("menuitemradio", { name: "Header" }).click();
			expect((await save).ok()).toBe(true);
			const stored = await setup.read();
			expect(stored.editorLayout.header).toEqual(["title", "terms:missing", "excerpt", "client"]);
		} finally {
			await setup.cleanup();
		}
	});

	test("keeps long names, their IDs and the buttons inside their row on a phone", async ({
		admin,
		page,
		serverInfo,
	}) => {
		const setup = await createCollection(page, serverInfo);
		try {
			const label = "Primary point of contact for partner organisations and press enquiries";
			const id = "primary_point_of_contact_for_partner_organisations_and_press_en";
			await setup.addField({ slug: id, label, type: "string" });
			await setup.setLayout({ panel: [{ id, label, fields: [id] }] });
			await admin.goto(`/content-types/${setup.collection}`);
			await admin.waitForShell();
			await page.setViewportSize({ width: 390, height: 844 });

			// Measures a whole row at once, since the sidebar slides away for a moment after the resize.
			const measure = (row: Locator) =>
				row.evaluate(
					(element, texts) => {
						const right = (node: Element) => node.getBoundingClientRect().right;
						const [, ...buttons] = element.querySelectorAll("button");
						const names = [...element.querySelectorAll("h4, span, code")].filter((node) =>
							texts.includes(node.textContent ?? ""),
						);
						return {
							onScreen: right(element) <= window.innerWidth,
							names: names.length,
							namesBeforeButtons: names.every(
								(node) => right(node) <= buttons[0]!.getBoundingClientRect().left,
							),
							buttonsInRow: buttons.every((button) => right(button) <= right(element)),
						};
					},
					[label, id],
				);
			for (const rowId of [`group-heading:${id}`, `field:${id}`]) {
				const row = page.locator(`[data-layout-row="${rowId}"]`);
				await expect(row.getByText(label, { exact: true })).toBeVisible();
				await expect
					.poll(() => measure(row))
					.toEqual({ onScreen: true, names: 2, namesBeforeButtons: true, buttonsInRow: true });
			}

			// Someone else deletes the field, so the server refuses the next change and names it.
			await setup.deleteField(id);
			await page.getByRole("button", { name: "Show SKU in" }).click();
			await page.getByRole("menuitemradio", { name: "Settings panel" }).click();
			const message = page.getByRole("alert").filter({ hasText: id });
			await expect(message).toBeVisible();
			expect(await message.evaluate((node) => node.scrollWidth - node.clientWidth)).toBe(0);
		} finally {
			await setup.cleanup();
		}
	});

	test("drops a field dragged just above the Settings panel at the end of the page, after its last group", async ({
		admin,
		page,
		serverInfo,
	}) => {
		// Tall enough that the drag never comes near the viewport's edges, where dnd-kit scrolls.
		await page.setViewportSize({ width: 1280, height: 2400 });
		const setup = await createCollection(page, serverInfo);
		try {
			const inventory = { id: "inventory", label: "Inventory", fields: ["sku", "client"] };
			await setup.setLayout({ page: ["content", inventory], panel: ["featured"] });
			await admin.goto(`/content-types/${setup.collection}`);
			await admin.waitForShell();
			const handle = page.getByRole("button", { name: "Move SKU", exact: true });
			await expect(handle).toBeVisible();

			const from = (await handle.boundingBox())!;
			const panel = (await page.getByRole("region", { name: "Settings panel" }).boundingBox())!;
			const x = from.x + from.width / 2;
			let y = from.y + from.height / 2;
			const frame = () =>
				page.evaluate(() => new Promise((resolve) => requestAnimationFrame(resolve)));
			const moveTo = async (next: number) => {
				await page.mouse.move(x, next);
				await frame();
				y = next;
			};
			const save = saved(page, setup.collection);
			await page.mouse.move(x, y);
			await page.mouse.down();
			await moveTo(y + 8);
			await moveTo(y + 4);

			// The middle of the drag preview picks the drop slot, so it has to be level with the pointer.
			const preview = (await page
				.locator('div[aria-hidden="true"]')
				.getByText("SKU", { exact: true })
				.boundingBox())!;
			expect(Math.abs(preview.y + preview.height / 2 - y)).toBeLessThan(3);
			const target = panel.y - 2;
			const start = y;
			for (let step = 1; step <= 10; step++) await moveTo(start + ((target - start) * step) / 10);
			// The drop takes the slot from the last drag-move event, which can trail the pointer by a render.
			for (let settle = 0; settle < 3; settle++) await moveTo(target - (settle % 2));
			await page.mouse.up();
			expect((await save).ok()).toBe(true);

			const stored = await setup.read();
			expect(stored.editorLayout.page).toEqual([
				"content",
				{ ...inventory, fields: ["client"] },
				"sku",
			]);
		} finally {
			await setup.cleanup();
		}
	});
});
