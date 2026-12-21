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
					<wp:post_status>inherit</wp:post_status>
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
});
