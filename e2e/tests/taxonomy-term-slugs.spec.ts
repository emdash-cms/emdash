import { test, expect } from "../fixtures";

const API_PATH = "/_emdash/api";

function apiHeaders(baseUrl: string, token: string): Record<string, string> {
	return {
		"Content-Type": "application/json",
		Authorization: `Bearer ${token}`,
		"X-EmDash-Request": "1",
		Origin: baseUrl,
	};
}

async function createTaxonomy(baseUrl: string, token: string, name: string): Promise<void> {
	const response = await fetch(`${baseUrl}${API_PATH}/taxonomies`, {
		method: "POST",
		headers: apiHeaders(baseUrl, token),
		body: JSON.stringify({ name, label: "Slug test tags", labelSingular: "Tag" }),
	});
	expect(response.ok).toBe(true);
}

async function deleteTaxonomy(baseUrl: string, token: string, name: string): Promise<void> {
	const response = await fetch(`${baseUrl}${API_PATH}/taxonomies/${name}`, {
		method: "DELETE",
		headers: apiHeaders(baseUrl, token),
	});
	expect(response.ok).toBe(true);
}

test.describe("taxonomy term slugs", () => {
	test("updates, edits, and deletes a slash-containing slug in the admin", async ({
		admin,
		page,
		serverInfo,
	}) => {
		await admin.devBypassAuth();
		const taxonomy = `e2e_slug_${Date.now()}`;
		const headers = apiHeaders(serverInfo.baseUrl, serverInfo.token);

		try {
			await createTaxonomy(serverInfo.baseUrl, serverInfo.token, taxonomy);
			const createResponse = await fetch(
				`${serverInfo.baseUrl}${API_PATH}/taxonomies/${taxonomy}/terms`,
				{
					method: "POST",
					headers,
					body: JSON.stringify({ slug: "webdev", label: "Web development" }),
				},
			);
			expect(createResponse.ok).toBe(true);

			await admin.goto(`/taxonomies/${taxonomy}`);
			await admin.waitForShell();
			await admin.waitForLoading();
			await page.getByRole("button", { name: "Edit Web development" }).click();
			const dialog = page.getByRole("dialog", { name: "Edit Tag", exact: true });
			await dialog.getByRole("textbox", { name: "Slug", exact: true }).fill("blog/webdev");

			const updateResponsePromise = page.waitForResponse(
				(response) => response.request().method() === "PUT" && response.url().includes("/terms/"),
			);
			await dialog.getByRole("button", { name: "Update" }).click();
			const updateResponse = await updateResponsePromise;

			expect(updateResponse.ok()).toBe(true);
			await expect(page.getByText("/blog/webdev", { exact: true })).toBeVisible();

			await page.getByRole("button", { name: "Edit Web development" }).click();
			await expect(dialog.getByRole("textbox", { name: "Slug", exact: true })).toHaveValue(
				"blog/webdev",
			);
			await dialog.getByLabel("Name").fill("Web development updated");
			const secondUpdatePromise = page.waitForResponse(
				(response) => response.request().method() === "PUT" && response.url().includes("/terms/"),
			);
			await dialog.getByRole("button", { name: "Update" }).click();
			const secondUpdate = await secondUpdatePromise;
			expect(secondUpdate.ok()).toBe(true);
			await expect(page.getByText("Web development updated", { exact: true })).toBeVisible();

			await page.getByRole("button", { name: "Actions for Web development updated" }).click();
			await page.getByRole("menuitem", { name: "Delete Web development updated" }).click();
			const confirm = page.getByRole("dialog").filter({ hasText: "permanently" });
			await confirm.getByRole("button", { name: "Delete" }).click();
			await expect(page.getByText("Web development updated", { exact: true })).not.toBeVisible();
		} finally {
			await deleteTaxonomy(serverInfo.baseUrl, serverInfo.token, taxonomy);
		}
	});

	test("addresses slash and reserved slugs through all term endpoints", async ({
		admin,
		page,
		serverInfo,
	}) => {
		await admin.devBypassAuth();
		const taxonomy = `e2e_api_slug_${Date.now()}`;
		const headers = apiHeaders(serverInfo.baseUrl, serverInfo.token);
		const slugs = ["blog/webdev", "%2F", "blog/webdev?#100%", "日本語/タグ"];
		const termPath = (slug: string, suffix = "") =>
			`${serverInfo.baseUrl}${API_PATH}/taxonomies/${taxonomy}/terms/${encodeURIComponent(slug)}${suffix}`;

		try {
			await createTaxonomy(serverInfo.baseUrl, serverInfo.token, taxonomy);
			for (const [index, slug] of slugs.entries()) {
				const label = `Term ${index}`;
				const create = await page.request.post(
					`${serverInfo.baseUrl}${API_PATH}/taxonomies/${taxonomy}/terms`,
					{ headers, data: { slug, label } },
				);
				expect(create.ok()).toBe(true);
				const created = (await create.json()).data.term;

				const get = await page.request.get(termPath(slug, "?locale=en"), { headers });
				expect(get.ok()).toBe(true);
				const term = (await get.json()).data.term;
				expect(term.slug).toBe(slug);
				expect(term.id).toBe(created.id);

				const updatedLabel = `${label} updated`;
				const update = await page.request.put(termPath(slug, "?locale=en"), {
					headers,
					data: { label: updatedLabel },
				});
				expect(update.ok()).toBe(true);

				const frLabel = `Terme ${index}`;
				const translation = await page.request.post(termPath(slug, "/translations?locale=en"), {
					headers,
					data: { locale: "fr", label: frLabel, slug },
				});
				expect(translation.ok()).toBe(true);

				const translations = await page.request.get(termPath(slug, "/translations?locale=en"), {
					headers,
				});
				expect(translations.ok()).toBe(true);
				expect(
					(await translations.json()).data.translations.map(
						(item: { locale: string }) => item.locale,
					),
				).toEqual(["en", "fr"]);

				const secondUpdate = await page.request.put(termPath(slug, "?locale=en"), {
					headers,
					data: { label: `${updatedLabel} again` },
				});
				expect(secondUpdate.ok()).toBe(true);
				const fr = await page.request.get(termPath(slug, "?locale=fr"), { headers });
				expect(fr.ok()).toBe(true);
				expect((await fr.json()).data.term.label).toBe(frLabel);
			}

			for (const slug of slugs) {
				const deletion = await page.request.delete(termPath(slug, "?locale=en"), { headers });
				expect(deletion.ok()).toBe(true);
				const en = await page.request.get(termPath(slug, "?locale=en"), { headers });
				expect(en.status()).toBe(404);
				const fr = await page.request.get(termPath(slug, "?locale=fr"), { headers });
				expect(fr.ok()).toBe(true);
			}
		} finally {
			await deleteTaxonomy(serverInfo.baseUrl, serverInfo.token, taxonomy);
		}
	});
});
