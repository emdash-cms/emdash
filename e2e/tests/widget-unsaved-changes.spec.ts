import { test, expect } from "../fixtures";

function apiHeaders(token: string, baseUrl: string) {
	return {
		"Content-Type": "application/json",
		Authorization: `Bearer ${token}`,
		"X-EmDash-Request": "1",
		Origin: baseUrl,
	};
}

type WidgetFixture = {
	areaName: string;
	widgetId: string;
	widgetTitle: string;
};

async function createWidgetFixture(
	baseUrl: string,
	headers: Record<string, string>,
	content: unknown[] = [
		{
			_type: "block",
			style: "normal",
			children: [{ _type: "span", text: "Initial content", marks: [] }],
			markDefs: [],
		},
	],
): Promise<WidgetFixture> {
	const areaName = `e2e-unsaved-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
	const widgetTitle = "Original Widget Title";
	const areaResponse = await fetch(`${baseUrl}/_emdash/api/widget-areas`, {
		method: "POST",
		headers,
		body: JSON.stringify({ name: areaName, label: "Widget Draft Area" }),
	});
	expect(areaResponse.ok).toBeTruthy();
	const createdWidgetResponse = await fetch(
		`${baseUrl}/_emdash/api/widget-areas/${areaName}/widgets`,
		{
			method: "POST",
			headers,
			body: JSON.stringify({ type: "content", title: widgetTitle, content }),
		},
	);
	expect(createdWidgetResponse.ok).toBeTruthy();
	const body = (await createdWidgetResponse.json()) as { data?: { id?: string } };
	const widgetId = body.data?.id;
	expect(widgetId).toBeTruthy();
	return { areaName, widgetId: widgetId!, widgetTitle };
}

async function deleteFixture(
	baseUrl: string,
	headers: Record<string, string>,
	fixture?: WidgetFixture,
) {
	if (fixture) {
		await fetch(`${baseUrl}/_emdash/api/widget-areas/${fixture.areaName}`, {
			method: "DELETE",
			headers,
		}).catch(() => {});
	}
}

async function openEditor(page: import("@playwright/test").Page, fixture: WidgetFixture) {
	await page.goto("/_emdash/admin/widgets");
	await expect(page.locator("h3", { hasText: "Widget Draft Area" })).toBeVisible({
		timeout: 10000,
	});
	const toggle = page
		.locator('button[aria-expanded="false"]')
		.filter({ hasText: fixture.widgetTitle });
	await expect(toggle).toBeVisible();
	await toggle.click();
	await expect(page.getByRole("textbox").first()).toBeVisible();
}

async function widgetResponse(
	baseUrl: string,
	headers: Record<string, string>,
	fixture: WidgetFixture,
) {
	const response = await fetch(`${baseUrl}/_emdash/api/widget-areas/${fixture.areaName}`, {
		headers,
	});
	const body = (await response.json()) as {
		data?: { widgets?: Array<{ id: string; title: string; content: unknown[] }> };
	};
	return body.data?.widgets?.find((widget) => widget.id === fixture.widgetId);
}

test.describe("Widget unsaved changes", () => {
	let headers: Record<string, string>;
	let baseUrl: string;
	let fixture: WidgetFixture | undefined;

	test.beforeEach(async ({ admin, serverInfo }) => {
		await admin.devBypassAuth();
		baseUrl = serverInfo.baseUrl;
		headers = apiHeaders(serverInfo.token, baseUrl);
		fixture = await createWidgetFixture(baseUrl, headers);
	});

	test.afterEach(async () => {
		await deleteFixture(baseUrl, headers, fixture);
		fixture = undefined;
	});

	test("shows dirty state and keeps or discards a title and content draft on collapse", async ({
		page,
	}) => {
		const current = fixture!;
		await openEditor(page, current);
		await page.getByRole("textbox", { name: "Title" }).fill("Edited title");
		const content = page.locator('[contenteditable="true"]').first();
		await content.click();
		await page.keyboard.press("Control+A");
		await page.keyboard.type("Edited content");
		await expect(page.getByText("Unsaved changes", { exact: true })).toBeVisible();

		const toggle = page
			.locator('button[aria-expanded="true"]')
			.filter({ hasText: current.widgetTitle });
		await toggle.click();
		const dialog = page.getByRole("dialog", { name: "Discard widget changes?" });
		await expect(dialog).toBeVisible();
		await dialog.getByRole("button", { name: "Keep editing" }).click();
		await expect(page.getByRole("textbox", { name: "Title" })).toHaveValue("Edited title");
		await toggle.click();
		await page
			.getByRole("dialog", { name: "Discard widget changes?" })
			.getByRole("button", { name: "Discard" })
			.click();
		await expect(page.getByRole("textbox", { name: "Title" })).not.toBeVisible();
		await page
			.locator('button[aria-expanded="false"]')
			.filter({ hasText: current.widgetTitle })
			.click();
		await expect(page.getByRole("textbox", { name: "Title" })).toHaveValue(current.widgetTitle);
		await expect(page.locator('[contenteditable="true"]').first()).toContainText("Initial content");
	});

	test("guards navigation, beforeunload, and clean pages", async ({ page }) => {
		const current = fixture!;
		await openEditor(page, current);
		await page.getByRole("textbox", { name: "Title" }).fill("Navigation draft");
		const dirtyBeforeUnload = await page.evaluate(() => {
			const event = new Event("beforeunload", { cancelable: true });
			window.dispatchEvent(event);
			return event.defaultPrevented;
		});
		expect(dirtyBeforeUnload).toBe(true);

		await page.getByRole("link", { name: "Dashboard" }).click();
		const guard = page.getByRole("dialog", { name: "Leave without saving?" });
		await expect(guard).toBeVisible();
		await guard.getByRole("button", { name: "Stay" }).click();
		await expect(page.getByRole("textbox", { name: "Title" })).toHaveValue("Navigation draft");
		await page.getByRole("link", { name: "Dashboard" }).click();
		await page
			.getByRole("dialog", { name: "Leave without saving?" })
			.getByRole("button", { name: "Leave" })
			.click();
		await expect(page).toHaveURL(/\/admin\/?$/);

		await page.goto("/_emdash/admin/widgets");
		await expect(page.locator("h3", { hasText: "Widget Draft Area" })).toBeVisible({
			timeout: 10000,
		});
		const cleanBeforeUnload = await page.evaluate(() => {
			const event = new Event("beforeunload", { cancelable: true });
			window.dispatchEvent(event);
			return event.defaultPrevented;
		});
		expect(cleanBeforeUnload).toBe(false);
		await openEditor(page, current);
		await expect(page.getByRole("textbox", { name: "Title" })).toHaveValue(current.widgetTitle);
	});

	test("keeps a failed save dirty and persists a successful save", async ({ page, serverInfo }) => {
		const current = fixture!;
		await openEditor(page, current);
		await page.getByRole("textbox", { name: "Title" }).fill("Failed draft");
		const endpoint = `**/api/widget-areas/${current.areaName}/widgets/${current.widgetId}`;
		await page.route(endpoint, async (route) => {
			if (route.request().method() === "PUT") {
				await route.fulfill({
					status: 500,
					contentType: "application/json",
					body: JSON.stringify({ error: { code: "SERVER_ERROR", message: "Simulated failure" } }),
				});
			} else await route.continue();
		});
		await page.getByRole("button", { name: "Save", exact: true }).click();
		await expect(page.getByText("Error updating widget", { exact: true })).toBeVisible();
		await expect(page.getByText("Simulated failure", { exact: true })).toBeVisible();
		await expect(page.getByText("Unsaved changes", { exact: true })).toBeVisible();
		expect((await widgetResponse(serverInfo.baseUrl, headers, current))?.title).toBe(
			current.widgetTitle,
		);
		await expect(page.getByRole("button", { name: "Save", exact: true })).toBeEnabled();

		await page.unroute(endpoint);
		await page.getByRole("textbox", { name: "Title" }).fill("Persisted title");
		await page.getByRole("button", { name: "Save", exact: true }).click();
		await expect(page.getByText("Unsaved changes", { exact: true })).not.toBeVisible();
		expect((await widgetResponse(serverInfo.baseUrl, headers, current))?.title).toBe(
			"Persisted title",
		);
	});

	test("keeps newer edits dirty while an earlier PUT is pending", async ({ page, serverInfo }) => {
		const current = fixture!;
		await openEditor(page, current);
		const endpoint = `**/api/widget-areas/${current.areaName}/widgets/${current.widgetId}`;
		let putCount = 0;
		let release!: () => void;
		const pending = new Promise<void>((resolve) => (release = resolve));
		await page.route(endpoint, async (route) => {
			if (route.request().method() === "PUT" && putCount++ === 0) {
				await pending;
			}
			await route.continue();
		});
		await page.getByRole("textbox", { name: "Title" }).fill("First draft");
		await page.getByRole("button", { name: "Save", exact: true }).click();
		await expect(page.getByRole("button", { name: "Saving..." })).toBeDisabled();
		await page.getByRole("textbox", { name: "Title" }).fill("Newer draft");
		release();
		await expect(page.getByRole("button", { name: "Save", exact: true })).toBeEnabled();
		await expect
			.poll(async () => (await widgetResponse(serverInfo.baseUrl, headers, current))?.title)
			.toBe("First draft");
		await expect(page.getByText("Unsaved changes", { exact: true })).toBeVisible();
		await expect(page.getByRole("textbox", { name: "Title" })).toHaveValue("Newer draft");
		await page.getByRole("button", { name: "Save", exact: true }).click();
		await expect(page.getByText("Unsaved changes", { exact: true })).not.toBeVisible();
		await expect
			.poll(async () => (await widgetResponse(serverInfo.baseUrl, headers, current))?.title)
			.toBe("Newer draft");
	});

	test("keeps a reverted draft dirty until the pending PUT completes", async ({
		page,
		serverInfo,
	}) => {
		test.setTimeout(60000);
		const current = fixture!;
		await openEditor(page, current);
		const endpoint = `**/api/widget-areas/${current.areaName}/widgets/${current.widgetId}`;
		let release!: () => void;
		let released = false;
		const pending = new Promise<void>((resolve) => (release = resolve));
		await page.route(endpoint, async (route) => {
			if (route.request().method() === "PUT" && !released) {
				await pending;
			}
			await route.continue();
		});

		try {
			const title = page.getByRole("textbox", { name: "Title" });
			await title.fill("Updated while saving");
			await page.getByRole("button", { name: "Save", exact: true }).click();
			await expect(page.getByRole("button", { name: "Saving..." })).toBeDisabled();
			await title.fill(current.widgetTitle);
			expect(
				await page.evaluate(() => {
					const event = new Event("beforeunload", { cancelable: true });
					window.dispatchEvent(event);
					return event.defaultPrevented;
				}),
			).toBe(true);

			await page.getByRole("link", { name: "Dashboard" }).click();
			const guard = page.getByRole("dialog", { name: "Leave without saving?" });
			await expect(guard).toBeVisible();
			await guard.getByRole("button", { name: "Stay" }).click();
			await expect(title).toHaveValue(current.widgetTitle);

			released = true;
			release();
			await expect(page.getByText("Unsaved changes", { exact: true })).toBeVisible();
			await expect
				.poll(async () => (await widgetResponse(serverInfo.baseUrl, headers, current))?.title)
				.toBe("Updated while saving");
			await page.getByRole("button", { name: "Save", exact: true }).click();
			await expect(page.getByText("Unsaved changes", { exact: true })).not.toBeVisible();
			await expect
				.poll(async () => (await widgetResponse(serverInfo.baseUrl, headers, current))?.title)
				.toBe(current.widgetTitle);
		} finally {
			if (!released) {
				released = true;
				release();
			}
		}
	});

	test("keeps saved edits when the widget area list refresh fails", async ({
		page,
		serverInfo,
	}) => {
		test.setTimeout(60000);
		const current = fixture!;
		await openEditor(page, current);
		const listEndpoint = "**/_emdash/api/widget-areas**";
		await page.route(listEndpoint, async (route) => {
			const url = new URL(route.request().url());
			if (route.request().method() === "GET" && url.pathname === "/_emdash/api/widget-areas") {
				await route.fulfill({
					status: 500,
					contentType: "application/json",
					body: JSON.stringify({
						error: { code: "SERVER_ERROR", message: "Simulated list failure" },
					}),
				});
			} else {
				await route.continue();
			}
		});

		const title = "Saved after list failure";
		const contentText = "Content saved after list failure";
		await page.getByRole("textbox", { name: "Title" }).fill(title);
		const content = page.locator('[contenteditable="true"]').first();
		await content.click();
		await page.keyboard.press("Control+A");
		await page.keyboard.type(contentText);
		await page.getByRole("button", { name: "Save", exact: true }).click();
		await expect(page.getByRole("button", { name: "Saving..." })).not.toBeVisible({
			timeout: 15000,
		});
		await expect(page.getByText("Unsaved changes", { exact: true })).not.toBeVisible();

		const toggle = page.locator('button[aria-expanded="true"]').filter({ hasText: title });
		await toggle.click();
		await page.locator('button[aria-expanded="false"]').filter({ hasText: title }).click();
		await expect(page.getByRole("textbox", { name: "Title" })).toHaveValue(title);
		await expect(page.locator('[contenteditable="true"]').first()).toContainText(contentText);

		const saved = await widgetResponse(serverInfo.baseUrl, headers, current);
		expect(saved?.title).toBe(title);
		expect(saved?.content).toMatchObject([
			{
				_type: "block",
				style: "normal",
				children: [{ _type: "span", text: contentText }],
			},
		]);
	});

	test("marks content-only edits dirty", async ({ page }) => {
		const current = fixture!;
		await openEditor(page, current);
		const content = page.locator('[contenteditable="true"]').first();
		await content.click();
		await page.keyboard.press("Control+A");
		await page.keyboard.type("Content-only draft");
		await expect(page.getByText("Unsaved changes", { exact: true })).toBeVisible();
		expect(
			await page.evaluate(() => {
				const event = new Event("beforeunload", { cancelable: true });
				window.dispatchEvent(event);
				return event.defaultPrevented;
			}),
		).toBe(true);
	});

	test("clears the dirty guard when a title is reverted", async ({ page }) => {
		const current = fixture!;
		await openEditor(page, current);
		const title = page.getByRole("textbox").first();
		await title.fill("Temporary title");
		await expect(page.getByText("Unsaved changes", { exact: true })).toBeVisible();
		await title.fill(current.widgetTitle);
		await expect(page.getByText("Unsaved changes", { exact: true })).not.toBeVisible();
		expect(
			await page.evaluate(() => {
				const event = new Event("beforeunload", { cancelable: true });
				window.dispatchEvent(event);
				return event.defaultPrevented;
			}),
		).toBe(false);
	});

	test("does not clear another widget's dirty guard when one is saved", async ({
		page,
		serverInfo,
	}) => {
		const current = fixture!;
		const secondTitle = "Second widget";
		const response = await fetch(
			`${serverInfo.baseUrl}/_emdash/api/widget-areas/${current.areaName}/widgets`,
			{
				method: "POST",
				headers,
				body: JSON.stringify({ type: "content", title: secondTitle }),
			},
		);
		expect(response.ok).toBeTruthy();
		await openEditor(page, current);
		await page.getByRole("textbox", { name: "Title" }).fill("First saved");
		await page.locator('button[aria-expanded="false"]').filter({ hasText: secondTitle }).click();
		await page.getByRole("textbox", { name: "Title" }).last().fill("Second draft");
		await expect(page.getByText("Unsaved changes", { exact: true })).toHaveCount(2);
		await page.getByRole("button", { name: "Save", exact: true }).first().click();
		await expect(page.getByText("Unsaved changes", { exact: true })).toHaveCount(1);
		await page.getByRole("link", { name: "Dashboard" }).click();
		await expect(page.getByRole("dialog", { name: "Leave without saving?" })).toBeVisible();
		await page
			.getByRole("dialog", { name: "Leave without saving?" })
			.getByRole("button", { name: "Stay" })
			.click();
	});

	test("marks menu selection dirty", async ({ page, serverInfo }) => {
		const current = fixture!;
		const menuName = `e2e-menu-${Date.now()}`;
		const menuResponse = await fetch(`${serverInfo.baseUrl}/_emdash/api/menus`, {
			method: "POST",
			headers,
			body: JSON.stringify({ name: menuName, label: "E2E menu" }),
		});
		expect(menuResponse.ok).toBeTruthy();
		try {
			const menuWidget = await fetch(
				`${serverInfo.baseUrl}/_emdash/api/widget-areas/${current.areaName}/widgets`,
				{
					method: "POST",
					headers,
					body: JSON.stringify({ type: "menu", title: "Menu widget" }),
				},
			);
			expect(menuWidget.ok).toBeTruthy();
			await openEditor(page, current);
			await page
				.locator('button[aria-expanded="false"]')
				.filter({ hasText: "Menu widget" })
				.click();
			await page.getByRole("combobox", { name: "Menu" }).click();
			await page.getByRole("option", { name: "E2E menu" }).click();
			await expect(page.getByText("Unsaved changes", { exact: true })).toBeVisible();
		} finally {
			await fetch(`${serverInfo.baseUrl}/_emdash/api/menus/${menuName}`, {
				method: "DELETE",
				headers,
			});
		}
	});

	test("marks a component prop edit dirty", async ({ page, serverInfo }) => {
		const current = fixture!;

		const response = await fetch(
			`${serverInfo.baseUrl}/_emdash/api/widget-areas/${current.areaName}/widgets`,
			{
				method: "POST",
				headers,
				body: JSON.stringify({
					type: "component",
					title: "Component widget",
					componentId: "core:recent-posts",
				}),
			},
		);
		expect(response.ok).toBeTruthy();
		await openEditor(page, current);
		await page
			.locator('button[aria-expanded="false"]')
			.filter({ hasText: "Component widget" })
			.click();
		await page.getByRole("spinbutton", { name: "Number of posts" }).fill("6");
		await expect(page.getByText("Unsaved changes", { exact: true })).toBeVisible();
	});

	test("plugin block dialog Save marks widget dirty and widget Save persists it", async ({
		page,
		serverInfo,
	}) => {
		const current = fixture!;
		const block = {
			_type: "youtube",
			_key: "youtube-1",
			id: "video-1",
			title: "Original block title",
		};
		const contentResponse = await fetch(
			`${serverInfo.baseUrl}/_emdash/api/widget-areas/${current.areaName}/widgets/${current.widgetId}`,
			{
				method: "PUT",
				headers,
				body: JSON.stringify({ title: current.widgetTitle, content: [block] }),
			},
		);
		expect(contentResponse.ok).toBeTruthy();
		await page.route("**/_emdash/api/manifest", async (route) => {
			const response = await route.fetch();
			const manifest = (await response.json()) as { data: { plugins: Record<string, unknown> } };
			manifest.data.plugins.embeds = {
				portableTextBlocks: [
					{
						type: "youtube",
						label: "YouTube Video",
						fields: [
							{ type: "text_input", action_id: "id", label: "YouTube URL" },
							{ type: "text_input", action_id: "title", label: "Title" },
						],
					},
				],
			};
			await route.fulfill({ response, json: manifest });
		});
		await openEditor(page, current);
		const blockNode = page.locator("[data-node-view-wrapper]").first();
		await blockNode.hover();
		await blockNode.getByRole("button", { name: /Edit/ }).click();
		const dialog = page.getByRole("dialog", { name: "Edit YouTube Video" });
		await expect(dialog).toBeVisible();
		await dialog.getByRole("textbox", { name: "Title" }).fill("New block title");
		await dialog.getByRole("button", { name: "Save", exact: true }).click();
		await expect(dialog).not.toBeVisible();
		await expect(page.getByText("Unsaved changes", { exact: true })).toBeVisible();
		expect((await widgetResponse(serverInfo.baseUrl, headers, current))?.content).toEqual([block]);
		await page.getByRole("button", { name: "Save", exact: true }).click();
		await expect(page.getByText("Unsaved changes", { exact: true })).not.toBeVisible();
		await expect
			.poll(async () => (await widgetResponse(serverInfo.baseUrl, headers, current))?.content)
			.toEqual([{ ...block, title: "New block title" }]);
	});

	test("shows the collapse guard in the actual Arabic locale", async ({ page }) => {
		await page
			.context()
			.addCookies([{ name: "emdash-locale", value: "ar", domain: "localhost", path: "/_emdash" }]);
		const current = fixture!;
		await openEditor(page, current);
		await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
		await expect(page.locator("html")).toHaveAttribute("lang", "ar");
		await page.getByRole("textbox").first().fill("Arabic draft");
		await expect(page.getByText(/Unsaved changes|تغييرات غير محفوظة/)).toBeVisible();
		await page
			.locator('button[aria-expanded="true"]')
			.filter({ hasText: current.widgetTitle })
			.click();
		await expect(
			page.getByRole("dialog", { name: /Discard widget changes|تجاهل تغييرات الأداة/ }),
		).toBeVisible();
	});
});
