import { readFileSync } from "node:fs";

import type { Locator, Page } from "@playwright/test";

import { test, expect } from "../fixtures";

const VIEWPORT = { width: 640, height: 700 };

async function activateWithoutFocus(page: Page, opener: Locator) {
	await page.evaluate(() => {
		(document.activeElement as HTMLElement | null)?.blur();
	});
	expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
	// Safari's pointer activation can leave focus on body. Suppress the default
	// mousedown focus without bypassing the browser's click event or React's onClick.
	await opener.evaluate((element) => {
		element.addEventListener("mousedown", (event) => event.preventDefault(), {
			capture: true,
			once: true,
		});
	});
	await opener.click();
}

async function activateVirtually(page: Page, opener: Locator) {
	await page.evaluate(() => {
		(document.activeElement as HTMLElement | null)?.blur();
	});
	expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
	await opener.evaluate((element) => element.click());
}

test.describe("dialog return focus", () => {
	test.beforeEach(async ({ admin }) => {
		await admin.devBypassAuth();
	});

	test("returns focus to menu actions after cancelling deletion", async ({
		admin,
		page,
		serverInfo,
	}) => {
		test.setTimeout(90_000);
		await admin.goToMenus();
		await admin.waitForLoading();
		await page.setViewportSize(VIEWPORT);

		const marker = crypto.randomUUID().slice(0, 8);
		const menuName = `dialog-focus-menu-${marker}`;
		const menuLabel = `Dialog Focus Menu ${marker}`;
		try {
			await admin.createMenu(menuName, menuLabel);
			await page.setViewportSize({ width: 1140, height: 700 });
			await admin.goToMenus();
			await admin.waitForLoading();

			const menuCard = page.getByRole("listitem").filter({ hasText: menuLabel });
			const actionsButton = menuCard.getByRole("button", { name: `Actions for ${menuLabel}` });
			await activateWithoutFocus(page, actionsButton);
			await page.getByRole("menuitem", { name: "Delete", exact: true }).click();

			const dialog = page.getByRole("dialog");
			await expect(dialog).toBeVisible();
			await dialog.getByRole("button", { name: "Cancel" }).click();
			await expect(dialog).not.toBeVisible();
			await expect(actionsButton).toBeFocused();

			await activateVirtually(page, actionsButton);
			await page
				.getByRole("menuitem", { name: "Delete", exact: true })
				.evaluate((element) => element.click());
			await expect(dialog).toBeVisible();
			await page.keyboard.press("Escape");
			await expect(dialog).not.toBeVisible();
			await expect(actionsButton).toBeFocused();

			await actionsButton.press("Enter");
			await page.getByRole("menuitem", { name: "Delete", exact: true }).press("Enter");
			await expect(dialog).toBeVisible();
			await dialog.getByRole("button", { name: "Cancel" }).press("Enter");
			await expect(dialog).not.toBeVisible();
			await expect(actionsButton).toBeFocused();
		} finally {
			const response = await page.request.delete(
				`${serverInfo.baseUrl}/_emdash/api/menus/${menuName}`,
				{
					headers: {
						Authorization: `Bearer ${serverInfo.token}`,
						"X-EmDash-Request": "1",
						Origin: serverInfo.baseUrl,
					},
				},
			);
			expect([200, 404]).toContain(response.status());
		}
	});

	test("returns focus to Replace after cancelling or confirming the featured image picker", async ({
		admin,
		page,
		serverInfo,
	}) => {
		test.setTimeout(90_000);
		const bytes = readFileSync("e2e/fixtures/assets/test-image.png");
		const replacementName = "dialog-focus-replacement.png";
		const headers = {
			Authorization: `Bearer ${serverInfo.token}`,
			"X-EmDash-Request": "1",
			Origin: serverInfo.baseUrl,
		};
		let replacementId: string | undefined;
		try {
			const uploadResponse = await page.request.post(`${serverInfo.baseUrl}/_emdash/api/media`, {
				headers,
				multipart: {
					file: {
						name: replacementName,
						mimeType: "image/png",
						buffer: Buffer.concat([bytes, Buffer.from(replacementName)]),
					},
					width: "1",
					height: "1",
				},
			});
			expect(uploadResponse.ok()).toBe(true);
			replacementId = (await uploadResponse.json()).data.item.id;

			await admin.goToNewContent("posts");
			await admin.waitForLoading();
			await page.setViewportSize(VIEWPORT);

			const featuredImageField = page.locator("#field-featured_image");
			const browseButton = featuredImageField.getByRole("button", {
				name: /browse for Featured Image/i,
			});
			await browseButton.focus();
			await browseButton.press("Enter");
			const picker = page.getByRole("dialog", { name: "Select Featured Image" });
			await picker.getByRole("button", { name: "test-image.png", exact: true }).first().click();
			await picker.getByRole("button", { name: "Select", exact: true }).click();
			await expect(featuredImageField.getByText("test-image.png", { exact: true })).toBeVisible();

			const replaceButton = featuredImageField.getByRole("button", {
				name: "Replace",
				exact: true,
			});
			await activateWithoutFocus(page, replaceButton);
			const replacePicker = page.getByRole("dialog", { name: "Replace Featured Image" });
			await expect(replacePicker).toBeVisible();
			await replacePicker.getByRole("button", { name: "Cancel" }).click();
			await expect(replacePicker).not.toBeVisible();
			await expect(replaceButton).toBeFocused();

			await replaceButton.focus();
			await replaceButton.press("Enter");
			await expect(replacePicker).toBeVisible();
			await page.keyboard.press("Escape");
			await expect(replacePicker).not.toBeVisible();
			await expect(replaceButton).toBeFocused();

			await activateVirtually(page, replaceButton);
			await expect(replacePicker).toBeVisible();
			await page.keyboard.press("Escape");
			await expect(replacePicker).not.toBeVisible();
			await expect(replaceButton).toBeFocused();

			await activateWithoutFocus(page, replaceButton);
			const replacementPicker = page.getByRole("dialog", { name: "Replace Featured Image" });
			await expect(replacementPicker).toBeVisible();
			await replacementPicker.getByRole("button", { name: replacementName, exact: true }).click();
			await replacementPicker.getByRole("button", { name: "Replace", exact: true }).click();
			await expect(replacementPicker).not.toBeVisible();
			await expect(featuredImageField.getByText(replacementName, { exact: true })).toBeVisible();
			await expect(replaceButton).toBeFocused();
		} finally {
			if (replacementId) {
				const response = await page.request.delete(
					`${serverInfo.baseUrl}/_emdash/api/media/${replacementId}`,
					{ headers },
				);
				expect(response.ok()).toBe(true);
			}
		}
	});
});
