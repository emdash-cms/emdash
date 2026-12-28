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

for (const enabled of [true, false]) {
	for (const locale of ["en", "ar"]) {
		test(`changed MCP tools can be ${enabled ? "approved" : "declined"} in ${locale}`, async ({
			admin,
			page,
		}) => {
			await admin.devBypassAuth();
			await page
				.context()
				.addCookies([
					{ name: "emdash-locale", value: locale, domain: "localhost", path: "/_emdash" },
				]);
			await page.setViewportSize({ width: 390, height: 900 });
			let needsApproval = true;
			let fail = true;
			let releaseRequest!: () => void;
			const blocked = new Promise<void>((resolve) => {
				releaseRequest = resolve;
			});
			await page.route("**/_emdash/api/admin/plugins", (route) =>
				route.fulfill({
					json: {
						success: true,
						data: {
							items: [
								{
									...plugin,
									mcpToolsConsentRequired: needsApproval,
									mcpToolsEnabled: needsApproval || enabled,
								},
							],
						},
					},
				}),
			);
			await page.route("**/_emdash/api/admin/plugins/editor-tools/mcp", async (route) => {
				await blocked;
				if (fail) {
					await route.fulfill({
						status: 500,
						json: { error: { code: "INTERNAL_ERROR", message: "Approval could not be saved" } },
					});
				} else {
					needsApproval = false;
					await route.fulfill({ json: { success: true, data: { enabled } } });
				}
			});
			await admin.goto("/plugins-manager");
			await admin.waitForHydration();
			await admin.waitForLoading();
			await admin.dismissOnboardingModal();
			await expect(page.locator("html")).toHaveAttribute("dir", locale === "ar" ? "rtl" : "ltr");
			const manager = page.locator("main");
			await manager.locator("button[aria-expanded]").click();
			const approve = manager.getByTestId("approve-plugin-mcp-tools");
			const decline = manager.getByTestId("disable-plugin-mcp-tools");
			const action = enabled ? approve : decline;
			await expect(approve).toBeVisible();
			await expect(decline).toBeVisible();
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
			await action.click();
			const request = await sent;
			expect(request.method()).toBe("PUT");
			expect(request.postDataJSON()).toEqual({ enabled });
			await expect(approve).toBeDisabled();
			await expect(decline).toBeDisabled();
			releaseRequest();
			await expect(manager.getByRole("alert")).toHaveText("Approval could not be saved");
			await expect(approve).toBeEnabled();
			await expect(decline).toBeEnabled();
			await expect(manager.getByRole("status")).toBeVisible();
			fail = false;
			await action.click();
			await expect(approve).not.toBeVisible();
			await expect(decline).not.toBeVisible();
			await expect(manager.getByRole("status")).not.toBeVisible();
			await expect(manager.getByRole("alert")).not.toBeVisible();
			await expect(manager.getByRole("switch")).toHaveCount(2);
			await expect(manager.getByRole("switch").last()).toBeChecked({ checked: enabled });
		});
	}
}

test("plugin readers cannot approve or decline changed MCP tools", async ({ admin, page }) => {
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
	await expect(page.getByTestId("approve-plugin-mcp-tools")).toBeDisabled();
	await expect(page.getByTestId("disable-plugin-mcp-tools")).toBeDisabled();
});

test("inactive plugins can still decline pending MCP approval", async ({ admin, page }) => {
	await admin.devBypassAuth();
	let needsApproval = true;
	await page.route("**/_emdash/api/admin/plugins", (route) =>
		route.fulfill({
			json: {
				data: {
					items: [
						{
							...plugin,
							enabled: false,
							status: "inactive",
							mcpToolsEnabled: needsApproval,
							mcpToolsConsentRequired: needsApproval,
						},
					],
				},
			},
		}),
	);
	await page.route("**/_emdash/api/admin/plugins/editor-tools/mcp", async (route) => {
		needsApproval = false;
		await route.fulfill({ json: { data: { enabled: false } } });
	});
	await admin.goto("/plugins-manager");
	await admin.waitForHydration();
	await admin.waitForLoading();
	await admin.dismissOnboardingModal();
	await page.getByRole("button", { name: "Expand details" }).click();
	await expect(page.getByTestId("approve-plugin-mcp-tools")).toBeDisabled();
	const decline = page.getByTestId("disable-plugin-mcp-tools");
	await expect(decline).toBeEnabled();
	const sent = page.waitForRequest("**/_emdash/api/admin/plugins/editor-tools/mcp");
	await decline.click();
	expect((await sent).postDataJSON()).toEqual({ enabled: false });
	await expect(decline).not.toBeVisible();
	await expect(page.getByRole("switch", { name: "Enable plugin MCP tools" })).not.toBeChecked();
});
