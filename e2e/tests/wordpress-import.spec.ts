/**
 * WordPress Import Wizard E2E Tests
 *
 * Tests the WordPress import page at /import/wordpress.
 * We can't test a full import without a real WP export file, but we
 * verify the wizard loads, shows the expected UI elements, and handles
 * basic validation.
 *
 * The wizard has two primary entry paths:
 * 1. Enter a WordPress site URL (probe + connect)
 * 2. Upload a WXR export file (.xml)
 *
 * Both paths are tested for initial rendering here.
 */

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

test.describe("WordPress Import", () => {
	test.beforeEach(async ({ admin }) => {
		await admin.devBypassAuth();
	});

	test.describe("Page rendering", () => {
		test("displays the import page with heading and step indicator", async ({ admin, page }) => {
			await admin.goto("/import/wordpress");
			await admin.waitForShell();
			await admin.waitForLoading();

			// Page heading
			await admin.expectPageTitle("Import from WordPress");

			// Subtitle
			await expect(
				page.getByText("Import posts, pages, and custom post types from WordPress"),
			).toBeVisible({ timeout: 10000 });
		});

		test("does not crash or show error state", async ({ admin, page }) => {
			await admin.goto("/import/wordpress");
			await admin.waitForShell();
			await admin.waitForLoading();

			// The page must actually render its heading (a blank page must fail)...
			await admin.expectPageTitle("Import from WordPress");
			// ...and must not show an error/crash state.
			await expect(page.locator("text=Failed to load")).not.toBeVisible();
			await expect(page.locator("text=Something went wrong")).not.toBeVisible();
		});
	});

	test.describe("URL input path", () => {
		test("shows URL input field and Check Site button", async ({ admin, page }) => {
			await admin.goto("/import/wordpress");
			await admin.waitForShell();
			await admin.waitForLoading();

			// URL input section
			await expect(page.locator("text=Enter your WordPress site URL")).toBeVisible({
				timeout: 10000,
			});

			// Input field
			const urlInput = page.locator('input[placeholder*="yoursite.com"]');
			await expect(urlInput).toBeVisible();

			// Check Site button (disabled by default since input is empty)
			const checkButton = page.getByRole("button", { name: "Check Site" });
			await expect(checkButton).toBeVisible();
			await expect(checkButton).toBeDisabled();
		});

		test("Check Site button enables when URL is entered", async ({ admin, page }) => {
			await admin.goto("/import/wordpress");
			await admin.waitForShell();
			await admin.waitForLoading();

			const urlInput = page.locator('input[placeholder*="yoursite.com"]');
			await urlInput.fill("https://example.com");

			const checkButton = page.getByRole("button", { name: "Check Site" });
			await expect(checkButton).toBeEnabled();
		});
	});

	test.describe("File upload path", () => {
		test("shows file upload drop zone with Browse button", async ({ admin, page }) => {
			await admin.goto("/import/wordpress");
			await admin.waitForShell();
			await admin.waitForLoading();

			// "or upload directly" divider
			await expect(page.locator("text=or upload directly")).toBeVisible({ timeout: 10000 });

			// Upload section text
			await expect(page.locator("text=Upload WordPress export file")).toBeVisible();
			await expect(page.locator("text=Drag and drop or click to browse")).toBeVisible();

			// Browse Files button (it's a styled label wrapping a hidden file input)
			await expect(page.locator("text=Browse Files")).toBeVisible();

			// Hidden file input should accept .xml
			const fileInput = page.locator('input[type="file"][accept=".xml"]');
			await expect(fileInput).toBeAttached();
		});
	});

	test("does not import taxonomy data before the media step for a media-only WXR", async ({
		admin,
		page,
		serverInfo,
	}) => {
		const rogueSlug = `e2e-wp-import-rogue-${Date.now()}`;
		const taxonomyUrl = `${serverInfo.baseUrl}${API_PATH}/taxonomies/tag`;
		const headers = apiHeaders(serverInfo.baseUrl, serverInfo.token);

		// The imported term must match an existing taxonomy to reach its public term list.
		const taxonomyResponse = await page.request.get(taxonomyUrl, { headers });
		expect(taxonomyResponse.ok()).toBe(true);

		const wxr = `<?xml version="1.0" encoding="UTF-8" ?>
		<rss version="2.0"
			xmlns:excerpt="http://wordpress.org/export/1.2/excerpt/"
			xmlns:content="http://purl.org/rss/1.0/modules/content/"
			xmlns:dc="http://purl.org/dc/elements/1.1/"
			xmlns:wp="http://wordpress.org/export/1.2/">
			<channel>
				<title>Media-only regression export</title>
				<link>https://wordpress.example.test</link>
				<wp:wxr_version>1.2</wp:wxr_version>
				<wp:base_site_url>https://wordpress.example.test</wp:base_site_url>
				<wp:base_blog_url>https://wordpress.example.test</wp:base_blog_url>
				<wp:tag>
					<wp:term_id>99</wp:term_id>
					<wp:tag_slug>${rogueSlug}</wp:tag_slug>
					<wp:tag_name>Rogue tag</wp:tag_name>
				</wp:tag>
				<item>
					<title>photo.jpg</title>
					<dc:creator>admin</dc:creator>
					<wp:post_id>1</wp:post_id>
					<wp:post_date>2025-01-01 00:00:00</wp:post_date>
					<wp:post_type>attachment</wp:post_type>
					<wp:status>inherit</wp:status>
					<wp:post_name>photo</wp:post_name>
					<wp:attachment_url>https://wordpress.example.test/photo.jpg</wp:attachment_url>
					<wp:postmeta>
						<wp:meta_key>_wp_attached_file</wp:meta_key>
						<wp:meta_value>photo.jpg</wp:meta_value>
					</wp:postmeta>
				</item>
			</channel>
		</rss>`;

		await admin.goto("/import/wordpress");
		await admin.waitForShell();
		await admin.waitForLoading();

		await admin.dismissOnboardingModal();

		const requests: string[] = [];
		page.on("request", (request) => {
			if (
				request.method() === "POST" &&
				/\/import\/wordpress\/(execute|prepare)$/.test(new URL(request.url()).pathname)
			) {
				requests.push(request.url());
			}
		});

		await page.locator('input[type="file"][accept=".xml"]').setInputFiles({
			name: "media-only.xml",
			mimeType: "text/xml",
			buffer: Buffer.from(wxr),
		});
		await expect(page.getByRole("button", { name: "Start Import" })).toBeVisible();
		await expect(
			page.getByText(
				"Only media will be imported. Content, menus, categories, and tags in this file will not be imported.",
			),
		).toBeVisible();
		await page.getByRole("button", { name: "Start Import" }).click();
		await expect(page.getByRole("button", { name: "Import Media" })).toBeVisible();

		expect(requests).toEqual([]);

		const termsResponse = await page.request.get(
			`${serverInfo.baseUrl}${API_PATH}/taxonomies/tag/terms?locale=en`,
			{ headers },
		);
		expect(termsResponse.ok()).toBe(true);
		const terms = (await termsResponse.json()).data.terms as Array<{ slug: string }>;
		expect(terms.some((term) => term.slug === rogueSlug)).toBe(false);
	});

	test("completes an attachment-only import without rewriting content", async ({
		admin,
		page,
		serverInfo,
	}) => {
		const headers = apiHeaders(serverInfo.baseUrl, serverInfo.token);
		const mediaResponse = await page.request.get(
			`${serverInfo.baseUrl}${API_PATH}/media/${serverInfo.mediaIds.testImage}`,
			{ headers },
		);
		expect(mediaResponse.ok(), await mediaResponse.text()).toBe(true);
		const seedMedia = (
			(await mediaResponse.json()) as {
				data: {
					item: { id: string; storageKey: string; url: string; width: number; height: number };
				};
			}
		).data.item;
		const fileUrl = `/_emdash/api/media/file/${seedMedia.storageKey}`;
		const sourceUrl = "https://images.example.net/render.png";
		let postId: string | undefined;
		try {
			const createResponse = await page.request.post(
				`${serverInfo.baseUrl}${API_PATH}/content/posts`,
				{
					headers,
					data: {
						slug: `e2e-wp-import-unrelated-${Date.now()}`,
						data: {
							title: "Unrelated published post",
							body: [sourceUrl, `${sourceUrl}?asset=warning`].map((url, index) => ({
								_type: "image",
								_key: `unrelated-${index}`,
								asset: { _ref: url, url, provider: "external" },
								width: 256,
								height: 256,
							})),
						},
					},
				},
			);
			expect(createResponse.ok(), await createResponse.text()).toBe(true);
			postId = ((await createResponse.json()) as { data: { item: { id: string } } }).data.item.id;
			const publishResponse = await page.request.post(
				`${serverInfo.baseUrl}${API_PATH}/content/posts/${postId}/publish`,
				{ headers, data: {} },
			);
			expect(publishResponse.ok(), await publishResponse.text()).toBe(true);

			const beforeResponse = await page.request.get(
				`${serverInfo.baseUrl}${API_PATH}/content/posts/${postId}`,
				{ headers },
			);
			expect(beforeResponse.ok(), await beforeResponse.text()).toBe(true);
			const beforeRecord = (
				(await beforeResponse.json()) as {
					data: { item: { data: { body: unknown }; version: number } };
				}
			).data.item;

			const wxr = `<?xml version="1.0" encoding="UTF-8" ?>
		<rss version="2.0"
			xmlns:dc="http://purl.org/dc/elements/1.1/"
			xmlns:wp="http://wordpress.org/export/1.2/">
			<channel>
				<title>Attachment-only completion export</title>
				<link>https://wordpress.example.test</link>
				<wp:wxr_version>1.2</wp:wxr_version>
				<item>
					<title>render.png</title>
					<dc:creator>admin</dc:creator>
					<wp:post_id>991</wp:post_id>
					<wp:post_date>2025-01-01 00:00:00</wp:post_date>
					<wp:post_type>attachment</wp:post_type>
					<wp:status>inherit</wp:status>
					<wp:post_name>render</wp:post_name>
					<wp:attachment_url>${sourceUrl}</wp:attachment_url>
					<wp:postmeta>
						<wp:meta_key>_wp_attached_file</wp:meta_key>
						<wp:meta_value>render.png</wp:meta_value>
					</wp:postmeta>
				</item>
			</channel>
		</rss>`;

			const rewriteRequests: string[] = [];
			page.on("request", (request) => {
				if (
					request.method() === "POST" &&
					new URL(request.url()).pathname.endsWith("/import/wordpress/rewrite-urls")
				) {
					rewriteRequests.push(request.url());
				}
			});
			await page.route("**/_emdash/api/import/wordpress/media", async (route) => {
				await route.fulfill({
					status: 200,
					contentType: "application/x-ndjson",
					body:
						JSON.stringify({
							type: "result",
							imported: [
								{
									wpId: 991,
									originalUrl: sourceUrl,
									newUrl: fileUrl,
									mediaId: seedMedia.id,
								},
							],
							failed: [],
							skipped: 0,
							urlMap: { [sourceUrl]: fileUrl },
						}) + "\n",
				});
			});

			await admin.goto("/import/wordpress");
			await admin.waitForShell();
			await admin.waitForLoading();
			await admin.dismissOnboardingModal();
			await page.locator('input[type="file"][accept=".xml"]').setInputFiles({
				name: "attachment-only-completion.xml",
				mimeType: "text/xml",
				buffer: Buffer.from(wxr),
			});
			await page.getByRole("button", { name: "Start Import" }).click();
			await page.getByRole("button", { name: "Import Media" }).click();
			await expect(page.getByText("Import Complete")).toBeVisible({ timeout: 15000 });
			await expect(page.getByRole("button", { name: "Import Another File" })).toBeVisible();

			expect(rewriteRequests).toEqual([]);
			const persistedMedia = await page.request.get(
				`${serverInfo.baseUrl}${API_PATH}/media/${seedMedia.id}`,
				{ headers },
			);
			expect(persistedMedia.ok(), await persistedMedia.text()).toBe(true);
			const persistedPayload = (await persistedMedia.json()) as {
				data: { item: { id: string; storageKey: string; width: number; height: number } };
			};
			expect(persistedPayload.data.item).toMatchObject({
				id: seedMedia.id,
				storageKey: seedMedia.storageKey,
				width: seedMedia.width,
				height: seedMedia.height,
			});
			const afterResponse = await page.request.get(
				`${serverInfo.baseUrl}${API_PATH}/content/posts/${postId}`,
				{ headers },
			);
			expect(afterResponse.ok(), await afterResponse.text()).toBe(true);
			const afterRecord = (
				(await afterResponse.json()) as {
					data: { item: { data: { body: unknown }; version: number } };
				}
			).data.item;
			expect(afterRecord.data.body).toEqual(beforeRecord.data.body);
			expect(afterRecord.version).toBe(beforeRecord.version);
		} finally {
			await page.unroute("**/_emdash/api/import/wordpress/media");
			if (postId) {
				await page.request.delete(`${serverInfo.baseUrl}${API_PATH}/content/posts/${postId}`, {
					headers,
				});
				await page.request.delete(
					`${serverInfo.baseUrl}${API_PATH}/content/posts/${postId}/permanent`,
					{ headers },
				);
			}
		}
	});

	test("continues a content import with a media-only split and rewrites only its batch", async ({
		admin,
		page,
		serverInfo,
	}) => {
		const headers = apiHeaders(serverInfo.baseUrl, serverInfo.token);
		const sourceUrl = "https://images.example.net/render.png";
		const collection = `wp_scope_${Date.now()}`;
		let collectionCreated = false;
		const slug = `e2e-wp-import-${Date.now()}`;
		const unrelatedSlug = `e2e-wp-import-unrelated-${Date.now()}`;
		let importedId: string | undefined;
		let unrelatedId: string | undefined;
		let analysisCalls = 0;
		const analyzeRoute = "**/_emdash/api/import/wordpress/analyze";
		const mediaRoute = "**/_emdash/api/import/wordpress/media";
		const mediaResponse = await page.request.get(
			`${serverInfo.baseUrl}${API_PATH}/media/${serverInfo.mediaIds.testImage}`,
			{ headers },
		);
		expect(mediaResponse.ok(), await mediaResponse.text()).toBe(true);
		const seedMedia = (
			(await mediaResponse.json()) as {
				data: { item: { id: string; storageKey: string; width: number; height: number } };
			}
		).data.item;
		const firstWxr = `<?xml version="1.0"?><rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:wp="http://wordpress.org/export/1.2/"><channel><title>Split</title><link>https://wordpress.example.test</link><wp:wxr_version>1.2</wp:wxr_version><item><title>Imported image post</title><wp:post_id>9911</wp:post_id><wp:post_date>2025-01-01 00:00:00</wp:post_date><wp:post_type>post</wp:post_type><wp:status>publish</wp:status><wp:post_name>${slug}</wp:post_name><content:encoded><![CDATA[<p>Imported</p><img src="${sourceUrl}">]]></content:encoded></item></channel></rss>`;
		const secondWxr = `<?xml version="1.0"?><rss version="2.0" xmlns:wp="http://wordpress.org/export/1.2/"><channel><title>Split media</title><link>https://wordpress.example.test</link><wp:wxr_version>1.2</wp:wxr_version><item><title>render.png</title><wp:post_id>9912</wp:post_id><wp:post_date>2025-01-01 00:00:00</wp:post_date><wp:post_type>attachment</wp:post_type><wp:status>inherit</wp:status><wp:post_name>render</wp:post_name><wp:attachment_url>${sourceUrl}</wp:attachment_url><wp:postmeta><wp:meta_key>_wp_attached_file</wp:meta_key><wp:meta_value>render.png</wp:meta_value></wp:postmeta></item></channel></rss>`;
		const rewriteRequests: Array<Record<string, unknown>> = [];

		await page.route(analyzeRoute, async (route) => {
			if (analysisCalls++ > 0) return route.continue();
			await route.fulfill({
				json: {
					data: {
						site: { title: "Split", url: "https://wordpress.example.test" },
						postTypes: [
							{
								name: "post",
								count: 1,
								suggestedCollection: collection,
								requiredFields: [],
								schemaStatus: { exists: true, fieldStatus: {}, canImport: true },
							},
						],
						attachments: { count: 0, items: [] },
						categories: 0,
						tags: 0,
						authors: [],
						customFields: [],
					},
				},
			});
		});
		await page.route(mediaRoute, async (route) =>
			route.fulfill({
				status: 200,
				contentType: "application/x-ndjson",
				body:
					JSON.stringify({
						type: "result",
						imported: [
							{
								wpId: 9912,
								originalUrl: sourceUrl,
								newUrl: `/_emdash/api/media/file/${seedMedia.storageKey}`,
								mediaId: seedMedia.id,
							},
						],
						failed: [],
						skipped: 0,
						urlMap: { [sourceUrl]: `/_emdash/api/media/file/${seedMedia.storageKey}` },
					}) + "\n",
			}),
		);
		page.on("request", (request) => {
			const url = new URL(request.url());
			if (request.method() === "POST" && url.pathname.endsWith("/import/wordpress/rewrite-urls")) {
				rewriteRequests.push(request.postDataJSON() as Record<string, unknown>);
			}
		});

		try {
			const schemaUrl = `${serverInfo.baseUrl}${API_PATH}/schema/collections`;
			const createdCollection = await page.request.post(schemaUrl, {
				headers,
				data: { slug: collection, label: "WordPress scope test" },
			});
			expect(createdCollection.ok(), await createdCollection.text()).toBe(true);
			collectionCreated = true;
			for (const [field, type] of [
				["title", "string"],
				["content", "portableText"],
				["excerpt", "text"],
			]) {
				const fieldResponse = await page.request.post(`${schemaUrl}/${collection}/fields`, {
					headers,
					data: { slug: field, label: field, type },
				});
				expect(fieldResponse.ok(), await fieldResponse.text()).toBe(true);
			}
			const unrelatedCreate = await page.request.post(
				`${serverInfo.baseUrl}${API_PATH}/content/posts`,
				{
					headers,
					data: {
						slug: unrelatedSlug,
						data: {
							title: "Unrelated published post",
							body: [sourceUrl, `${sourceUrl}?asset=warning`].map((url, index) => ({
								_type: "image",
								_key: `unrelated-${index}`,
								asset: { _ref: url, url, provider: "external" },
								width: 256,
								height: 256,
							})),
						},
					},
				},
			);
			expect(unrelatedCreate.ok(), await unrelatedCreate.text()).toBe(true);
			unrelatedId = ((await unrelatedCreate.json()) as { data: { item: { id: string } } }).data.item
				.id;
			const publish = await page.request.post(
				`${serverInfo.baseUrl}${API_PATH}/content/posts/${unrelatedId}/publish`,
				{ headers, data: {} },
			);
			expect(publish.ok(), await publish.text()).toBe(true);
			const beforeResponse = await page.request.get(
				`${serverInfo.baseUrl}${API_PATH}/content/posts/${unrelatedId}`,
				{ headers },
			);
			expect(beforeResponse.ok(), await beforeResponse.text()).toBe(true);
			const unrelatedBefore = (
				(await beforeResponse.json()) as {
					data: { item: { data: { body: unknown }; version: number } };
				}
			).data.item;

			await admin.goto("/import/wordpress");
			await admin.waitForShell();
			await admin.waitForLoading();
			await admin.dismissOnboardingModal();
			await page.locator('input[type="file"][accept=".xml"]').setInputFiles({
				name: "content.xml",
				mimeType: "text/xml",
				buffer: Buffer.from(firstWxr),
			});
			await page.getByRole("button", { name: "Start Import", exact: true }).click();
			await expect(page.getByText("Import Complete", { exact: true })).toBeVisible({
				timeout: 20000,
			});

			const listResponse = await page.request.get(
				`${serverInfo.baseUrl}${API_PATH}/content/${collection}?locale=en`,
				{ headers },
			);
			expect(listResponse.ok(), await listResponse.text()).toBe(true);
			const importedItems = (await listResponse.json()).data.items as Array<{
				id: string;
				slug: string;
			}>;
			importedId = importedItems.find((item) => item.slug === slug)?.id;
			expect(importedId).toBeDefined();
			const firstImportedResponse = await page.request.get(
				`${serverInfo.baseUrl}${API_PATH}/content/${collection}/${importedId}`,
				{ headers },
			);
			expect(firstImportedResponse.ok(), await firstImportedResponse.text()).toBe(true);
			const firstImported = (
				(await firstImportedResponse.json()) as { data: { item: { id: string; status?: string } } }
			).data.item;
			importedId = firstImported.id;
			expect(firstImported.status).toBe("published");

			await page.getByRole("button", { name: "Continue This Split Import", exact: true }).click();
			await page
				.locator('input[type="file"][accept=".xml"]')
				.setInputFiles({ name: "media.xml", mimeType: "text/xml", buffer: Buffer.from(secondWxr) });
			await page.getByRole("button", { name: "Start Import", exact: true }).click();
			await page.getByRole("button", { name: "Import Media", exact: true }).click();
			await expect(page.getByText("Import Complete", { exact: true })).toBeVisible({
				timeout: 20000,
			});

			expect(analysisCalls).toBe(2);
			expect(rewriteRequests).toHaveLength(1);
			expect(rewriteRequests[0]).toMatchObject({
				metadataOnly: true,
				rewriteBatchId: expect.any(String),
			});
			expect(rewriteRequests[0].rewriteTokens).toEqual(
				expect.arrayContaining([expect.any(String)]),
			);

			const importedResponse = await page.request.get(
				`${serverInfo.baseUrl}${API_PATH}/content/${collection}/${importedId}`,
				{ headers },
			);
			expect(importedResponse.ok(), await importedResponse.text()).toBe(true);
			const imported = (
				(await importedResponse.json()) as {
					data: {
						item: {
							id: string;
							status?: string;
							data: { content: Array<Record<string, unknown>> };
						};
					};
				}
			).data.item;
			expect(imported.id).toBe(importedId);
			expect(imported.status).toBe("published");
			const image = imported.data.content.find((block) => block._type === "image") as Record<
				string,
				unknown
			>;
			expect(image.asset).toMatchObject({ _ref: seedMedia.id });
			expect(image).toMatchObject({ width: seedMedia.width, height: seedMedia.height });

			const afterResponse = await page.request.get(
				`${serverInfo.baseUrl}${API_PATH}/content/posts/${unrelatedId}`,
				{ headers },
			);
			expect(afterResponse.ok(), await afterResponse.text()).toBe(true);
			const unrelatedAfter = (
				(await afterResponse.json()) as {
					data: { item: { data: { body: unknown }; version: number } };
				}
			).data.item;
			expect(unrelatedAfter.data.body).toEqual(unrelatedBefore.data.body);
			expect(unrelatedAfter.version).toBe(unrelatedBefore.version);
		} finally {
			await page.unroute(analyzeRoute);
			await page.unroute(mediaRoute);
			for (const [targetCollection, id] of [
				[collection, importedId],
				["posts", unrelatedId],
			]) {
				if (!id) continue;
				const deleted = await page.request.delete(
					`${serverInfo.baseUrl}${API_PATH}/content/${targetCollection}/${id}`,
					{ headers },
				);
				expect(deleted.ok(), await deleted.text()).toBe(true);
				const permanentlyDeleted = await page.request.delete(
					`${serverInfo.baseUrl}${API_PATH}/content/${targetCollection}/${id}/permanent`,
					{ headers },
				);
				expect(permanentlyDeleted.ok(), await permanentlyDeleted.text()).toBe(true);
			}
			if (collectionCreated) {
				const deletedCollection = await page.request.delete(
					`${serverInfo.baseUrl}${API_PATH}/schema/collections/${collection}`,
					{ headers },
				);
				expect(deletedCollection.ok(), await deletedCollection.text()).toBe(true);
			}
		}
	});
});
