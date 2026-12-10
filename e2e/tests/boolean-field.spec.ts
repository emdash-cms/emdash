import { test, expect } from "../fixtures";

for (const direction of ["ltr", "rtl"] as const) {
	test.describe(`boolean field hit target (${direction})`, () => {
		test.use({ hasTouch: true });

		test("only the switch and its label toggle the field", async ({ admin, page, serverInfo }) => {
			await admin.devBypassAuth();
			await admin.dismissOnboardingModal();

			const collection = `boolean_target_${crypto.randomUUID().slice(0, 8)}`;
			const headers = {
				Authorization: `Bearer ${serverInfo.token}`,
				"X-EmDash-Request": "1",
				Origin: serverInfo.baseUrl,
			};
			const create = async (url: string, data: unknown) => {
				const response = await page.request.post(url, { headers, data });
				expect(response.ok(), `${url}: ${await response.text()}`).toBe(true);
				return response.json();
			};

			await create("/_emdash/api/schema/collections", {
				slug: collection,
				label: "Boolean Target Pages",
				labelSingular: "Boolean Target Page",
				routable: false,
			});
			try {
				await create(`/_emdash/api/schema/collections/${collection}/fields`, {
					slug: "featured",
					label: "Featured",
					type: "boolean",
				});
				const entry = await create(`/_emdash/api/content/${collection}`, {
					slug: "boolean-target",
					data: { featured: false },
				});
				await page.context().addCookies([
					{
						name: "emdash-locale",
						value: direction === "rtl" ? "ar" : "en",
						domain: "localhost",
						path: "/_emdash",
					},
				]);
				await page.goto(`/_emdash/admin/content/${collection}/${entry.data.item.id}`);
				await expect(page.locator("html")).toHaveAttribute("dir", direction);

				const row = page.locator('[data-editorial-field="featured"]');
				const switchControl = row.getByRole("switch");
				const label = row.locator("label").filter({ hasText: "Featured" });
				await expect(switchControl).not.toBeChecked();
				await expect(label).toBeVisible();

				const box = (await row.boundingBox())!;
				const text = await label.evaluate((element) => {
					const range = document.createRange();
					range.selectNodeContents(element);
					const rect = range.getBoundingClientRect();
					return { x: rect.x, right: rect.right };
				});
				const x = direction === "rtl" ? (box.x + text.x) / 2 : (text.right + box.x + box.width) / 2;
				const y = box.y + box.height / 2;
				await page.touchscreen.tap(x, y);
				await expect(switchControl).not.toBeChecked();
				await page.mouse.click(x, y);
				await expect(switchControl).not.toBeChecked();

				await label.tap();
				await expect(switchControl).toBeChecked();
				await switchControl.tap();
				await expect(switchControl).not.toBeChecked();
				await switchControl.focus();
				await page.keyboard.press("Space");
				await expect(switchControl).toBeChecked();

				const comment = row.getByRole("button");
				await expect(comment).toBeVisible();
				await comment.tap();
				await expect(switchControl).toBeChecked();
			} finally {
				const response = await page.request.delete(
					`/_emdash/api/schema/collections/${collection}?force=true`,
					{ headers },
				);
				expect(response.ok(), await response.text()).toBe(true);
			}
		});
	});
}
