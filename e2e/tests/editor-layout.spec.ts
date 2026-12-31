/**
 * The content editor drawn from a collection's editor layout: revealing settings panel fields
 * from a blocked publish and a field link, the pinned body toolbar, the field frame on
 * property rows and panel fields, and long header values staying inside the column. Each test
 * creates its own collection and sets its layout through the schema API.
 */

import type { Page } from "@playwright/test";

import { test, expect } from "../fixtures";

interface Setup {
	collection: string;
	entryId: string;
	cleanup: () => Promise<void>;
}

function paragraph(text: string) {
	return {
		_type: "block",
		_key: "p1",
		style: "normal",
		markDefs: [],
		children: [{ _type: "span", _key: "p1-span", text, marks: [] }],
	};
}

async function clearAdminLayout(page: Page) {
	const response = await page.request.post("/_emdash/api/auth/me", {
		headers: { "X-EmDash-Request": "1" },
		data: { action: "setAdminLayout", adminLayout: null },
	});
	expect(response.ok()).toBe(true);
}

async function hideEditorSections(page: Page, hidden: string[]) {
	const response = await page.request.post("/_emdash/api/auth/me", {
		headers: { "X-EmDash-Request": "1" },
		data: {
			action: "setAdminLayout",
			adminLayout: { version: 1, nav: { order: [], hidden: [] }, editor: { order: [], hidden } },
		},
	});
	expect(response.ok(), await response.text()).toBe(true);
}

/**
 * A collection with a title, a body, a Client property row in the header, an Internal note under
 * Details (required, and empty in the entry, unless `noteRequired` is false), and an Inventory
 * group holding a SKU of at most four characters.
 */
async function createLayoutCollection(
	page: Page,
	serverInfo: { token: string; baseUrl: string },
	{
		data = {},
		noteRequired = true,
	}: { data?: Record<string, unknown>; noteRequired?: boolean } = {},
): Promise<Setup> {
	const collection = `layout_${crypto.randomUUID().slice(0, 8)}`;
	const headers = {
		Authorization: `Bearer ${serverInfo.token}`,
		"X-EmDash-Request": "1",
		Origin: serverInfo.baseUrl,
	};
	const send = async (method: "post" | "put", url: string, body: unknown) => {
		const response = await page.request[method](url, { headers, data: body });
		expect(response.ok(), `${url}: ${await response.text()}`).toBe(true);
		return response.json();
	};

	await send("post", "/_emdash/api/schema/collections", {
		slug: collection,
		label: "Layout Pages",
		labelSingular: "Layout Page",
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
			{ slug: "content", label: "Content", type: "portableText" },
			{ slug: "client", label: "Client", type: "string" },
			{ slug: "sku", label: "SKU", type: "string" },
		]) {
			await send("post", `/_emdash/api/schema/collections/${collection}/fields`, field);
		}
		const entry = await send("post", `/_emdash/api/content/${collection}`, {
			slug: "layout-entry",
			data: { title: "Layout entry", content: [paragraph("Plain words in the body.")], ...data },
		});
		// The note and the limit come after the entry, which the server would refuse with them.
		const fields = `/_emdash/api/schema/collections/${collection}/fields`;
		await send("post", fields, {
			slug: "note",
			label: "Internal note",
			type: "string",
			required: noteRequired,
		});
		await send("put", `${fields}/sku`, { validation: { maxLength: 4 } });
		const updated = await send("put", `/_emdash/api/schema/collections/${collection}`, {
			titleField: "title",
			editorLayout: {
				header: ["title", "client"],
				panel: ["note", { id: "inventory", label: "Inventory", fields: ["sku"] }],
			},
		});
		expect(updated.data.item.resolvedEditorLayout).toBeTruthy();
		return { collection, entryId: entry.data.item.id, cleanup };
	} catch (error) {
		await cleanup();
		throw error;
	}
}

async function publish(page: Page) {
	await page.getByRole("button", { name: "Publish now", exact: true }).click();
	await page
		.getByRole("dialog", { name: "Publish now?" })
		.getByRole("button", { name: "Publish now", exact: true })
		.click();
}

test.describe("Editor layout", () => {
	test.beforeEach(async ({ admin, page }) => {
		await admin.devBypassAuth();
		await admin.dismissOnboardingModal();
		await clearAdminLayout(page);
	});

	test.afterEach(async ({ page }) => {
		await clearAdminLayout(page);
	});

	test("publishing with an empty required panel field opens the closed panel and focuses it", async ({
		admin,
		page,
		serverInfo,
	}) => {
		const setup = await createLayoutCollection(page, serverInfo);
		try {
			await page.addInitScript(() => {
				localStorage.setItem("emdash-editor-settings-panel", "hidden");
			});
			await admin.goToEditContent(setup.collection, setup.entryId);
			const panel = page.getByRole("complementary", { name: "Settings" });
			await expect(panel).toHaveAttribute("inert");

			await publish(page);

			await expect(page.getByRole("textbox", { name: "Internal note" })).toBeFocused();
			await expect(panel).not.toHaveAttribute("inert");
			await expect(page.getByText("This field is required")).toBeVisible();
		} finally {
			await setup.cleanup();
		}
	});

	test("publishing with an empty required panel field opens the settings sheet at phone width", async ({
		admin,
		page,
		serverInfo,
	}) => {
		const setup = await createLayoutCollection(page, serverInfo);
		try {
			await admin.goToEditContent(setup.collection, setup.entryId);
			await page.setViewportSize({ width: 390, height: 844 });

			await publish(page);

			const note = page.getByRole("textbox", { name: "Internal note" });
			await expect(note).toBeVisible();
			await expect(note).toBeFocused();
		} finally {
			await setup.cleanup();
		}
	});

	test("publishing with an over-long value in a hidden group section shows that section", async ({
		admin,
		page,
		serverInfo,
	}) => {
		const setup = await createLayoutCollection(page, serverInfo, {
			data: { sku: "TOO-LONG" },
			noteRequired: false,
		});
		try {
			await hideEditorSections(page, ["group:inventory"]);
			await admin.goToEditContent(setup.collection, setup.entryId);
			const inventory = page.locator('[data-settings-section="group:inventory"]');
			await expect(page.getByRole("textbox", { name: "Title" })).toBeVisible();
			await expect(inventory).toHaveCount(0);

			await publish(page);

			await expect(inventory).toBeVisible();
			await expect(inventory.getByRole("textbox", { name: "SKU" })).toBeFocused();
		} finally {
			await setup.cleanup();
		}
	});

	test("a field link to a panel field opens the panel and focuses the field", async ({
		admin,
		page,
		serverInfo,
	}) => {
		const setup = await createLayoutCollection(page, serverInfo);
		try {
			await page.addInitScript(() => {
				localStorage.setItem("emdash-editor-settings-panel", "hidden");
			});
			await admin.goto(`/content/${setup.collection}/${setup.entryId}?field=sku`);

			await expect(page.getByRole("textbox", { name: "SKU" })).toBeFocused();
			await expect(page.getByRole("complementary", { name: "Settings" })).not.toHaveAttribute(
				"inert",
			);
			await expect(page).not.toHaveURL(/field=/);
		} finally {
			await setup.cleanup();
		}
	});

	test("the pinned toolbar formats the body after focus has been in the title, from one Tab stop", async ({
		admin,
		page,
		serverInfo,
	}) => {
		const setup = await createLayoutCollection(page, serverInfo);
		try {
			await admin.goToEditContent(setup.collection, setup.entryId);
			const body = page.locator("[data-emdash-editor-variant='document'] .ProseMirror");
			await body.getByText("Plain words in the body.").dblclick();
			await page.getByRole("textbox", { name: "Title" }).click();

			const toolbar = page.getByRole("toolbar", { name: "Text formatting" });
			await toolbar.getByRole("button", { name: "Bold" }).click();
			await expect(body.locator("strong")).toHaveCount(1);

			const focusInToolbar = () =>
				toolbar.evaluate((element) => element.contains(document.activeElement));
			await page.getByRole("textbox", { name: "Title" }).focus();
			for (let step = 0; step < 3 && !(await focusInToolbar()); step++) {
				await page.keyboard.press("Shift+Tab");
			}
			expect(await focusInToolbar()).toBe(true);
			await expect(page.locator(":focus")).toHaveAttribute("tabindex", "0");
			await expect(toolbar.locator('[tabindex="0"]')).toHaveCount(1);
			await page.keyboard.press("Shift+Tab");
			expect(await focusInToolbar()).toBe(false);
		} finally {
			await setup.cleanup();
		}
	});

	test("property rows and panel fields have the comment control", async ({
		admin,
		page,
		serverInfo,
	}) => {
		const setup = await createLayoutCollection(page, serverInfo);
		try {
			// Wide enough for the comments margin and the settings panel to show together.
			await page.setViewportSize({ width: 1800, height: 1000 });
			await admin.goToEditContent(setup.collection, setup.entryId);
			const margin = page.getByRole("complementary", { name: "Comments" });

			for (const [field, label] of [
				["client", "Client"],
				["note", "Internal note"],
			] as const) {
				const frame = page.locator(`[data-editorial-field="${field}"]`);
				await frame.hover();
				const comment = frame.getByRole("button", { name: `Comment on ${label}` });
				await expect(comment).toBeVisible();
				await comment.click();
				await expect(margin.getByPlaceholder("Write a comment")).toBeVisible();
				await margin.getByRole("button", { name: "Cancel" }).first().click();
				await expect(margin.getByPlaceholder("Write a comment")).toHaveCount(0);
			}
		} finally {
			await setup.cleanup();
		}
	});

	test("a long term and byline stay inside the editor column", async ({
		admin,
		page,
		serverInfo,
	}) => {
		const headers = {
			Authorization: `Bearer ${serverInfo.token}`,
			"X-EmDash-Request": "1",
			Origin: serverInfo.baseUrl,
		};
		const send = async (method: "post" | "put" | "delete", url: string, body?: unknown) => {
			const response = await page.request[method](url, { headers, data: body });
			expect(response.ok(), `${url}: ${await response.text()}`).toBe(true);
			return response.json();
		};
		const setup = await createLayoutCollection(page, serverInfo, { noteRequired: false });
		const taxonomy = `tags_${crypto.randomUUID().slice(0, 8)}`;
		let bylineId: string | undefined;
		let taxonomyCreated = false;
		try {
			await send("post", "/_emdash/api/taxonomies", {
				name: taxonomy,
				label: "Tags",
				hierarchical: false,
				collections: [setup.collection],
			});
			taxonomyCreated = true;
			const term = await send("post", `/_emdash/api/taxonomies/${taxonomy}/terms`, {
				label: "https://developer.mozilla.org/en-US/docs/Web/HTML/Element/textarea",
			});
			await send(
				"post",
				`/_emdash/api/content/${setup.collection}/${setup.entryId}/terms/${taxonomy}`,
				{ termIds: [term.data.term.id] },
			);
			const byline = await send("post", "/_emdash/api/admin/bylines", {
				slug: `team-${taxonomy.replaceAll("_", "-")}`,
				displayName: "The Northwind Industries Holdings Editorial & Communications Team",
				isGuest: true,
			});
			bylineId = byline.data.id;
			await send("put", `/_emdash/api/content/${setup.collection}/${setup.entryId}`, {
				bylines: [{ bylineId }],
			});
			await send("put", `/_emdash/api/schema/collections/${setup.collection}`, {
				editorLayout: { header: ["terms", "title", "bylines"] },
			});

			// The column is narrowest with the settings panel open beside it.
			await page.setViewportSize({ width: 1024, height: 768 });
			await admin.goToEditContent(setup.collection, setup.entryId);
			const header = page.locator("[data-emdash-editor-header]");
			await expect(header.getByRole("button", { name: /developer\.mozilla\.org/ })).toBeVisible();
			await expect(header.getByRole("button", { name: /Northwind/ })).toBeVisible();

			const outside = await header.evaluate((element) => {
				let column = element.parentElement;
				while (column && getComputedStyle(column).overflowX === "visible") {
					column = column.parentElement;
				}
				const edge = column!.getBoundingClientRect().right;
				return [...element.querySelectorAll("button, textarea")]
					.filter((control) => control.getBoundingClientRect().right > edge + 1)
					.map((control) => control.getAttribute("aria-label") ?? control.textContent);
			});
			expect(outside).toEqual([]);
		} finally {
			await setup.cleanup();
			if (bylineId) await send("delete", `/_emdash/api/admin/bylines/${bylineId}`);
			if (taxonomyCreated) await send("delete", `/_emdash/api/taxonomies/${taxonomy}`);
		}
	});
});
