import type { PluginInfo } from "../../packages/admin/src/lib/api/plugins";
import { test, expect } from "../fixtures";

const plugin: PluginInfo = {
	id: "editor-tools",
	name: "Editorial tools",
	version: "1.1.0",
	enabled: true,
	status: "active",
	source: "config",
	capabilities: [],
	hasAdminPages: false,
	hasDashboardWidgets: false,
	hasHooks: false,
	hasSettings: false,
	mcpToolsEnabled: true,
	mcpToolsConsentRequired: true,
	mcpTools: [
		{
			name: "preview",
			description: "Preview a post with updated editorial guidance.",
			route: "preview",
			permission: "content:read",
			destructive: false,
		},
	],
};

for (const locale of ["en", "ar"]) {
	test(`changed MCP tools can be reapproved in ${locale}`, async ({ admin, page }) => {
		await admin.devBypassAuth();
		await page
			.context()
			.addCookies([
				{ name: "emdash-locale", value: locale, domain: "localhost", path: "/_emdash" },
			]);
		await page.setViewportSize({ width: 390, height: 900 });
		let needsApproval = true;
		let fail = true;
		await page.route("**/_emdash/api/admin/plugins", (route) =>
			route.fulfill({
				json: {
					success: true,
					data: { items: [{ ...plugin, mcpToolsConsentRequired: needsApproval }] },
				},
			}),
		);
		await page.route("**/_emdash/api/admin/plugins/editor-tools/mcp", async (route) => {
			if (fail) {
				await route.fulfill({
					status: 500,
					json: { error: { code: "INTERNAL_ERROR", message: "Approval could not be saved" } },
				});
			} else {
				needsApproval = false;
				await route.fulfill({ json: { success: true, data: { enabled: true } } });
			}
		});
		await admin.goto("/plugins-manager");
		await admin.waitForHydration();
		await admin.waitForLoading();
		await admin.dismissOnboardingModal();
		await expect(page.locator("html")).toHaveAttribute("dir", locale === "ar" ? "rtl" : "ltr");
		const manager = page.locator("main");
		await manager.locator("button[aria-expanded]").click();
		const approve =
			locale === "en"
				? manager.getByRole("button", { name: "Approve updated tools" })
				: manager.locator("button:not([aria-expanded]):not([role='switch'])");
		await expect(approve).toBeVisible();
		await expect(manager.getByRole("status")).toBeVisible();
		if (locale === "en") {
			await expect(manager.getByRole("status")).toContainText("Agent access is off");
		}
		await expect(manager.getByRole("switch")).toHaveCount(1);
		await expect(manager.getByText(plugin.mcpTools![0].description)).toBeVisible();
		expect(await page.locator("main").evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
			true,
		);
		const sent = page.waitForRequest("**/_emdash/api/admin/plugins/editor-tools/mcp");
		await approve.click();
		const request = await sent;
		expect(request.method()).toBe("PUT");
		expect(request.postDataJSON()).toEqual({ enabled: true });
		await expect(manager.getByRole("alert")).toHaveText("Approval could not be saved");
		await expect(approve).toBeEnabled();
		await expect(manager.getByRole("status")).toBeVisible();
		fail = false;
		await approve.click();
		await expect(approve).not.toBeVisible();
		await expect(manager.getByRole("status")).not.toBeVisible();
		await expect(manager.getByRole("alert")).not.toBeVisible();
		await expect(manager.getByRole("switch")).toHaveCount(2);
		await expect(manager.getByRole("switch").last()).toBeChecked();
	});
}

test("plugin readers cannot approve changed MCP tools", async ({ admin, page }) => {
	await admin.devBypassAuth();
	await page.route("**/_emdash/api/admin/plugins", (route) =>
		route.fulfill({ json: { data: { items: [plugin] } } }),
	);
	await page.route("**/_emdash/api/auth/me", (route) =>
		route.fulfill({ json: { data: { id: "editor", role: 40 } } }),
	);
	await admin.goto("/plugins-manager");
	await admin.waitForHydration();
	await admin.waitForLoading();
	await admin.dismissOnboardingModal();
	await page.getByRole("button", { name: "Expand details" }).click();
	await expect(page.getByRole("button", { name: "Approve updated tools" })).toBeDisabled();
});
