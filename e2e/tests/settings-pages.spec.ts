/**
 * Settings Pages E2E Tests
 *
 * Tests the SEO and Email settings sub-pages.
 * These are form-based pages that load settings from the API and save them.
 *
 * The primary class of bug we're catching: API response shape mismatches
 * that crash the page on load, or save mutations that silently fail.
 */

import { test, expect } from "../fixtures";

// API patterns
const SETTINGS_API_PATTERN = /\/api\/settings$/;

test.describe("SEO Settings", () => {
	test.beforeEach(async ({ admin }) => {
		await admin.devBypassAuth();
	});

	test("page renders with heading and form", async ({ admin, page }) => {
		await admin.goto("/settings/seo");
		await admin.waitForShell();
		await admin.waitForLoading();

		// Page heading
		await expect(page.locator("h1")).toContainText("SEO Settings");

		// Should show the SEO section
		await expect(
			page.getByRole("heading", { name: "Search Engine Optimization", exact: true }),
		).toBeVisible({ timeout: 10000 });
	});

	test("displays expected SEO fields", async ({ admin, page }) => {
		await admin.goto("/settings/seo");
		await admin.waitForShell();
		await admin.waitForLoading();

		for (const label of [
			"Title Separator",
			"Google Verification",
			"Bing Verification",
			"robots.txt",
		]) {
			await expect(page.getByRole("textbox", { name: label, exact: true })).toBeVisible({
				timeout: 5000,
			});
		}

		await expect(page.getByRole("button", { name: "Saved", exact: true }).first()).toBeVisible();
	});

	test("saves SEO settings and persists across reload", async ({ admin, page }) => {
		await admin.goto("/settings/seo");
		await admin.waitForShell();
		await admin.waitForLoading();

		const testVerification = `e2e-verify-${Date.now()}`;

		// Fill the Google Verification field
		const googleInput = page.getByRole("textbox", {
			name: "Google Verification",
			exact: true,
		});
		await googleInput.fill(testVerification);

		// Wait for save response
		const saveResponse = page.waitForResponse(
			(res) =>
				SETTINGS_API_PATTERN.test(res.url()) &&
				res.request().method() === "POST" &&
				res.status() === 200,
			{ timeout: 15000 },
		);

		await page.getByRole("button", { name: "Save", exact: true }).first().click();
		await saveResponse;

		// Success banner
		await expect(page.locator("text=SEO settings saved")).toBeVisible({ timeout: 5000 });

		// Reload
		await admin.goto("/settings/seo");
		await admin.waitForShell();
		await admin.waitForLoading();

		// Value should persist
		const googleInputAfterReload = page.getByRole("textbox", {
			name: "Google Verification",
			exact: true,
		});
		await expect(googleInputAfterReload).toHaveValue(testVerification, { timeout: 10000 });
	});

	test("preserves legacy social links when SEO settings are saved", async ({
		admin,
		page,
		serverInfo,
	}) => {
		const headers = {
			"Content-Type": "application/json",
			Authorization: `Bearer ${serverInfo.token}`,
			"X-EmDash-Request": "1",
			Origin: serverInfo.baseUrl,
		};
		const clearIdentity = await fetch(`${serverInfo.baseUrl}/_emdash/api/settings`, {
			method: "POST",
			headers,
			body: JSON.stringify({ identity: null }),
		});
		expect(clearIdentity.ok).toBe(true);

		const legacyHandle = `legacy-${Date.now()}`;
		const seedLegacySocial = await fetch(`${serverInfo.baseUrl}/_emdash/api/settings`, {
			method: "POST",
			headers,
			body: JSON.stringify({ social: { github: legacyHandle } }),
		});
		expect(seedLegacySocial.ok).toBe(true);

		await admin.goto("/settings/seo");
		await admin.waitForShell();
		await admin.waitForLoading();
		await expect(page.getByText(legacyHandle, { exact: true })).toBeVisible();

		await page
			.getByRole("textbox", { name: "Google Verification", exact: true })
			.fill(`e2e-legacy-${Date.now()}`);
		const saveResponse = page.waitForResponse(
			(response) =>
				SETTINGS_API_PATTERN.test(response.url()) &&
				response.request().method() === "POST" &&
				response.ok(),
		);
		await page.getByRole("button", { name: "Save", exact: true }).first().click();
		await saveResponse;

		const settingsResponse = await fetch(`${serverInfo.baseUrl}/_emdash/api/settings`, {
			headers: { Authorization: `Bearer ${serverInfo.token}`, Origin: serverInfo.baseUrl },
		});
		expect(settingsResponse.ok).toBe(true);
		const settings = (await settingsResponse.json()) as {
			data: {
				social?: { github?: string };
				identity?: { links?: Array<{ platform: string; value: string }> };
			};
		};
		expect(settings.data.social?.github).toBe(legacyHandle);
		expect(
			settings.data.identity?.links?.some(
				(link) => link.platform === "github" && link.value === legacyHandle,
			),
		).toBe(true);

		await admin.goto("/settings/seo");
		await admin.waitForShell();
		await admin.waitForLoading();
		await expect(page.getByText(legacyHandle, { exact: true })).toBeVisible();
	});
});

test.describe("Profile Settings", () => {
	test.beforeEach(async ({ admin }) => {
		await admin.devBypassAuth();
	});

	test("saves the signed-in user's profile links across reload", async ({ admin, page }) => {
		const profileValue = `e2e-user-${Date.now()}`;
		await admin.goto("/settings/profile");
		await admin.waitForShell();
		await admin.waitForLoading();

		await page.getByRole("button", { name: "Add Profile Link" }).click();
		const dialog = page.getByRole("dialog");
		await dialog.getByRole("textbox", { name: "Handle or URL" }).fill(profileValue);
		await dialog.getByRole("switch", { name: 'Verify identity with rel="me"' }).click();
		await dialog.getByRole("button", { name: "Add", exact: true }).click();
		await expect(page.getByText(profileValue, { exact: true })).toBeVisible();

		const saveResponse = page.waitForResponse(
			(response) =>
				response.url().includes("/api/auth/me") &&
				response.request().method() === "POST" &&
				response.ok(),
		);
		await page.getByRole("button", { name: "Save", exact: true }).first().click();
		await saveResponse;
		await expect(page.getByText("Profile links saved", { exact: true })).toBeVisible();

		await admin.goto("/settings/profile");
		await admin.waitForShell();
		await admin.waitForLoading();
		await expect(page.getByText(profileValue, { exact: true })).toBeVisible();
	});
});

test.describe("Language Switcher", () => {
	test.beforeEach(async ({ admin }) => {
		await admin.devBypassAuth();
	});

	test("settings page shows language select", async ({ admin, page }) => {
		await admin.goto("/settings");
		await admin.waitForShell();

		const languageSelect = page.getByRole("combobox", { name: "Language", exact: true });
		await expect(languageSelect).toBeVisible();
	});

	test("switching language updates the UI", async ({ admin, page }) => {
		await admin.goto("/settings");
		await admin.waitForShell();

		// Switch to German
		await page.getByRole("combobox", { name: "Language", exact: true }).click();
		await page.getByRole("option", { name: "Deutsch", exact: true }).click();

		await expect(page.locator("h1")).toContainText("Einstellungen", { timeout: 5000 });

		// Switch back — the select now shows "Deutsch" as its value
		await page.getByRole("combobox").filter({ hasText: "Deutsch" }).click();
		await page.getByRole("option", { name: "English", exact: true }).click();

		await expect(page.locator("h1")).toContainText("Settings", { timeout: 5000 });
	});
});

test.describe("Email Settings", () => {
	test.beforeEach(async ({ admin }) => {
		await admin.devBypassAuth();
	});

	test("page renders with heading and pipeline status", async ({ admin, page }) => {
		await admin.goto("/settings/email");
		await admin.waitForShell();
		await admin.waitForLoading();

		// Page heading
		await expect(page.locator("h1")).toContainText("Email Settings");

		// Should show the Email Pipeline section
		await expect(page.getByRole("heading", { name: "Email Pipeline" })).toBeVisible({
			timeout: 10000,
		});
	});
});
