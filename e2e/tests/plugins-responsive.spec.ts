import type { PluginInfo } from "../../packages/admin/src/lib/api";
import { test, expect } from "../fixtures";

const plugin: PluginInfo = {
	id: "responsive-plugin",
	name: "Forms and moderation with a deliberately long plugin name",
	version: "1.2.3",
	enabled: true,
	status: "active",
	source: "config",
	description: "Forms, widgets and moderation tools for your site.",
	capabilities: ["hooks", "content:read", "content:write"],
	hasAdminPages: true,
	hasDashboardWidgets: true,
	hasHooks: true,
	hasSettings: true,
};

for (const locale of ["en", "ar"]) {
	for (const width of [320, 390, 1280]) {
		test(`plugin controls fit at ${width}px in ${locale}`, async ({ admin, page }) => {
			await admin.devBypassAuth();
			await page
				.context()
				.addCookies([
					{ name: "emdash-locale", value: locale, domain: "localhost", path: "/_emdash" },
				]);
			await page.route("**/_emdash/api/admin/plugins", (route) =>
				route.fulfill({ json: { success: true, data: { items: [plugin] } } }),
			);
			await admin.goto("/plugins-manager");
			await admin.waitForHydration();
			await admin.waitForLoading();
			await admin.dismissOnboardingModal();
			await page.setViewportSize({ width, height: 800 });

			const heading = page.getByRole("heading", { name: plugin.name });
			await expect(heading).toBeVisible();
			await expect(page.locator("html")).toHaveAttribute("dir", locale === "ar" ? "rtl" : "ltr");
			const card = heading.locator("../../../..");
			const actions = card.locator("a, button");
			await expect(actions).toHaveCount(4);

			await expect(async () => {
				const main = await page.locator("main").evaluate((el) => ({
					width: el.clientWidth,
					scrollWidth: el.scrollWidth,
				}));
				expect(main.scrollWidth).toBeLessThanOrEqual(main.width);
				const bounds = await card.boundingBox();
				expect(bounds).not.toBeNull();
				expect(bounds!.x).toBeGreaterThanOrEqual(0);
				expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(width);
				for (const action of await actions.all()) {
					const box = await action.boundingBox();
					expect(box).not.toBeNull();
					expect(box!.x).toBeGreaterThanOrEqual(bounds!.x);
					expect(box!.x + box!.width).toBeLessThanOrEqual(bounds!.x + bounds!.width);
				}
			}).toPass({ timeout: 5000 });

			const title = await heading.evaluate((el) => ({
				width: el.clientWidth,
				scrollWidth: el.scrollWidth,
				ellipsis: getComputedStyle(el).textOverflow,
			}));
			expect(title.width).toBeGreaterThan(100);
			if (width < 400) {
				expect(title.scrollWidth).toBeGreaterThan(title.width);
				expect(title.ellipsis).toBe("ellipsis");
			}

			const indicators = heading.locator("../..").locator(":scope > div").last();
			expect(await indicators.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
			for (const indicator of await indicators.locator(":scope > span").all()) {
				const indicatorBox = await indicator.boundingBox();
				for (const action of await actions.all()) {
					const actionBox = await action.boundingBox();
					expect(
						indicatorBox!.x < actionBox!.x + actionBox!.width &&
							indicatorBox!.x + indicatorBox!.width > actionBox!.x &&
							indicatorBox!.y < actionBox!.y + actionBox!.height &&
							indicatorBox!.y + indicatorBox!.height > actionBox!.y,
					).toBe(false);
				}
			}
		});
	}
}
