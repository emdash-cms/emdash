import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { test, expect } from "../fixtures";

const cases = [
	{
		name: "New York",
		timezoneId: "America/New_York",
		day: "2026-09-24",
		timestamp: "2026-09-25T02:56:26.014Z",
		displayed: "Sep 24, 2026",
		from: "2026-09-24T04:00:00.000Z",
		to: "2026-09-25T03:59:59.999Z",
	},
	{
		name: "New York spring DST transition",
		timezoneId: "America/New_York",
		day: "2026-03-08",
		timestamp: "2026-03-09T03:30:00.000Z",
		displayed: "Mar 8, 2026",
		from: "2026-03-08T05:00:00.000Z",
		to: "2026-03-09T03:59:59.999Z",
	},
	{
		name: "New York fall DST transition",
		timezoneId: "America/New_York",
		day: "2026-11-01",
		timestamp: "2026-11-02T04:30:00.000Z",
		displayed: "Nov 1, 2026",
		from: "2026-11-01T04:00:00.000Z",
		to: "2026-11-02T04:59:59.999Z",
	},
	{
		name: "Tokyo",
		timezoneId: "Asia/Tokyo",
		day: "2026-09-24",
		timestamp: "2026-09-23T16:30:00.000Z",
		displayed: "Sep 24, 2026",
		from: "2026-09-23T15:00:00.000Z",
		to: "2026-09-24T14:59:59.999Z",
	},
	{
		name: "UTC",
		timezoneId: "UTC",
		day: "2026-09-24",
		timestamp: "2026-09-24T02:56:26.014Z",
		displayed: "Sep 24, 2026",
		from: "2026-09-24T00:00:00.000Z",
		to: "2026-09-24T23:59:59.999Z",
	},
];

for (const scenario of cases) {
	test.describe(`Content date filters: ${scenario.name}`, () => {
		test.use({ locale: "en-US", timezoneId: scenario.timezoneId });
		test.skip(
			process.env.EMDASH_E2E_TARGET === "cloudflare",
			"Uses the Node fixture database to set a deterministic save timestamp",
		);

		test("filters Updated by the date shown in the list", async ({ admin }) => {
			await admin.devBypassAuth();
			await admin.page.clock.setFixedTime(new Date(`${scenario.day}T12:00:00Z`));
			const title = `Date filter regression ${Date.now()}`;
			const response = await admin.page.request.post("/_emdash/api/content/posts", {
				headers: { "X-EmDash-Request": "1" },
				data: { slug: `local-date-filter-${Date.now()}`, data: { title } },
			});
			expect(response.ok(), await response.text()).toBe(true);
			const {
				data: {
					item: { id },
				},
			} = await response.json();

			try {
				const { tempDataDir } = JSON.parse(
					await readFile(join(tmpdir(), "emdash-pw-server.json"), "utf8"),
				) as { tempDataDir: string };
				const database = new DatabaseSync(join(tempDataDir, "test.db"));
				try {
					database
						.prepare("UPDATE ec_posts SET updated_at = ? WHERE id = ?")
						.run(scenario.timestamp, id);
				} finally {
					database.close();
				}

				await admin.goToContent("posts");
				await admin.waitForLoading();
				const row = admin.page.getByRole("row").filter({
					has: admin.page.getByRole("link", { name: title, exact: true }),
				});

				await admin.page.getByLabel("Date field to filter on").click();
				await admin.page.getByRole("option", { name: "Updated", exact: true }).click();
				await admin.page.getByRole("button", { name: /Filter by date range/ }).click();
				const filtered = admin.page.waitForResponse((res) => {
					const url = new URL(res.url());
					return url.pathname === "/_emdash/api/content/posts" && url.searchParams.has("dateFrom");
				});
				await admin.page.locator(`td[data-day="${scenario.day}"] button`).click();
				await admin.page.getByRole("button", { name: "Done", exact: true }).click();
				const result = await filtered;
				await expect(
					admin.page.getByRole("button", { name: "Done", exact: true }),
				).not.toBeVisible();
				await expect(row).toBeVisible();
				await expect(row).toContainText(scenario.displayed);
				const bounds = new URL(result.url()).searchParams;
				expect(bounds.get("dateFrom")).toBe(scenario.from);
				expect(bounds.get("dateTo")).toBe(scenario.to);
			} finally {
				const deleted = await admin.page.request.delete(`/_emdash/api/content/posts/${id}`, {
					headers: { "X-EmDash-Request": "1" },
				});
				expect(deleted.ok(), await deleted.text()).toBe(true);
			}
		});
	});
}
