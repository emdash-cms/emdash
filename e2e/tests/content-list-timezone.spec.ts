import type { APIResponse } from "@playwright/test";

import { test, expect } from "../fixtures";

const SITE_TIMEZONE = "UTC";
const BROWSER_TIMEZONE = "America/Nuuk";
const STORED_DATETIME = "2026-03-28T23:30:00Z";

function headers(baseUrl: string, token: string): Record<string, string> {
	return {
		"Content-Type": "application/json",
		Authorization: `Bearer ${token}`,
		"X-EmDash-Request": "1",
		Origin: baseUrl,
	};
}

async function expectOk(response: APIResponse): Promise<void> {
	expect(response.ok(), `${response.url()} returned ${response.status()}`).toBe(true);
}

test.use({ timezoneId: BROWSER_TIMEZONE, locale: "en-US" });

test("keeps the site date when the browser skips the last hour of the day", async ({
	admin,
	page,
	serverInfo,
}) => {
	await admin.devBypassAuth();
	const requestHeaders = headers(serverInfo.baseUrl, serverInfo.token);
	const collection = `timezone_${Date.now()}`;

	const settingsResponse = await page.request.get("/_emdash/api/settings", {
		headers: requestHeaders,
	});
	await expectOk(settingsResponse);
	const { data: previousSettings } = (await settingsResponse.json()) as {
		data: { timezone?: string };
	};

	try {
		const setTimezone = await page.request.post("/_emdash/api/settings", {
			headers: requestHeaders,
			data: { timezone: SITE_TIMEZONE },
		});
		await expectOk(setTimezone);

		const collectionResponse = await page.request.post("/_emdash/api/schema/collections", {
			headers: requestHeaders,
			data: {
				slug: collection,
				label: "Timezone Events",
				labelSingular: "Timezone Event",
				supports: ["drafts", "revisions"],
			},
		});
		expect(collectionResponse.status()).toBe(201);

		const fieldResponse = await page.request.post(
			`/_emdash/api/schema/collections/${collection}/fields`,
			{
				headers: requestHeaders,
				data: { slug: "event_date", label: "Event date", type: "datetime", indexed: true },
			},
		);
		await expectOk(fieldResponse);

		const updateResponse = await page.request.put(`/_emdash/api/schema/collections/${collection}`, {
			headers: requestHeaders,
			data: { dateField: "event_date", admin: { listColumns: ["event_date"] } },
		});
		await expectOk(updateResponse);

		const contentResponse = await page.request.post(`/_emdash/api/content/${collection}`, {
			headers: requestHeaders,
			data: {
				slug: "nuuk-edge-case",
				data: { event_date: STORED_DATETIME },
			},
		});
		expect(contentResponse.status()).toBe(201);

		await admin.goto(`/content/${collection}`);
		await admin.waitForLoading();

		const table = page.getByRole("table");
		await expect(table).toBeVisible();
		const row = table.getByRole("row").filter({ hasText: "nuuk-edge-case" });
		await expect(row).toBeVisible();

		await expect(row.getByRole("cell").filter({ hasText: /^Mar 28, 2026$/ })).toHaveCount(2);
		await expect(row.getByText("Mar 28, 2026", { exact: true })).toHaveCount(3);
	} finally {
		const restored = await page.request.post("/_emdash/api/settings", {
			headers: requestHeaders,
			data: { timezone: previousSettings.timezone ?? "UTC" },
		});
		await expectOk(restored);
		const deleted = await page.request.delete(
			`/_emdash/api/schema/collections/${collection}?force=true`,
			{ headers: requestHeaders },
		);
		await expectOk(deleted);
	}
});
