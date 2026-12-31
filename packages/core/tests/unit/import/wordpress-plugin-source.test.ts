/**
 * Tests for WordPress plugin import source fetch behaviour:
 * - custom taxonomy assignments on normalized items
 * - full media pagination in analyze() (regression: only page 1 was fetched)
 * - ?rest_route= fallback for sites with plain permalinks
 */

import type { APIContext } from "astro";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { handleContentCreate } from "../../../src/api/handlers/content.js";
import { POST as analyzeRoute } from "../../../src/astro/routes/api/import/wordpress-plugin/analyze.js";
import { POST as executeRoute } from "../../../src/astro/routes/api/import/wordpress-plugin/execute.js";
import { MediaRepository } from "../../../src/database/repositories/media.js";
import { OptionsRepository } from "../../../src/database/repositories/options.js";
import { TaxonomyRepository } from "../../../src/database/repositories/taxonomy.js";
import type { PluginMenu } from "../../../src/import/menus.js";
import { importMenusFromPlugin } from "../../../src/import/menus.js";
import {
	clearSources,
	probeUrl,
	registerSource,
	SiteChallengeError,
} from "../../../src/import/registry.js";
import { wordpressPluginSource } from "../../../src/import/sources/wordpress-plugin.js";
import { setDefaultDnsResolver } from "../../../src/import/ssrf.js";
import { getMenuWithDb } from "../../../src/menus/index.js";
import type { Storage } from "../../../src/storage/types.js";
import { JPEG_4x4, PNG_4x4 } from "../../utils/image-fixtures.js";
import {
	setupTestDatabase,
	setupTestDatabaseWithCollections,
	teardownTestDatabase,
} from "../../utils/test-db.js";

// ─── Mock fetch ──────────────────────────────────────────────────────────────

const mockFetch = vi.fn();
vi.stubGlobal("fetch", mockFetch);

// Bypass DoH so the fetch mock only sees the calls these tests model.
let previousResolver: ReturnType<typeof setDefaultDnsResolver> | undefined;
beforeAll(() => {
	previousResolver = setDefaultDnsResolver(async () => ["93.184.216.34"]);
});
afterAll(() => {
	setDefaultDnsResolver(previousResolver ?? null);
});

beforeEach(() => {
	mockFetch.mockReset();
});

function toUrlString(input: RequestInfo | URL): string {
	return typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
}

function getUserAgentFromCall(call: [RequestInfo | URL, RequestInit | undefined]): string | null {
	const [, init] = call;
	const headers = new Headers(init?.headers ?? {});
	return headers.get("User-Agent");
}

function expectUserAgentOnCall(index: number) {
	const call = mockFetch.mock.calls[index] as
		| [RequestInfo | URL, RequestInit | undefined]
		| undefined;
	expect(call, `expected at least ${index + 1} fetch call(s)`).toBeDefined();
	expect(getUserAgentFromCall(call!)).toBe("EmDash-Importer/1.0");
}

function expectUserAgentOnAllCalls() {
	for (let i = 0; i < mockFetch.mock.calls.length; i++) {
		expectUserAgentOnCall(i);
	}
}

// ─── Fixtures ────────────────────────────────────────────────────────────────

function makePost(overrides: Record<string, unknown> = {}) {
	return {
		id: 1,
		post_type: "post",
		status: "publish",
		slug: "hello",
		title: "Hello",
		content: "",
		excerpt: "",
		date: "2024-01-01T00:00:00",
		date_gmt: "2024-01-01T00:00:00",
		modified: "2024-01-01T00:00:00",
		modified_gmt: "2024-01-01T00:00:00",
		author: null,
		parent: null,
		menu_order: 0,
		taxonomies: {},
		meta: {},
		...overrides,
	};
}

function contentResponse(items: unknown[]) {
	return new Response(
		JSON.stringify({ items, total: items.length, pages: 1, page: 1, per_page: 100 }),
		{ status: 200 },
	);
}

function makeAnalyzeResponse(attachmentCount: number) {
	return {
		site: { title: "Test Site", url: "https://example.com" },
		post_types: [],
		taxonomies: [],
		authors: [],
		attachments: { count: attachmentCount, by_type: {} },
	};
}

function mediaPage(page: number, pages: number, ids: number[]) {
	return new Response(
		JSON.stringify({
			items: ids.map((id) => ({
				id,
				url: `https://example.com/wp-content/uploads/${id}.jpg`,
				filename: `${id}.jpg`,
				mime_type: "image/jpeg",
				title: `Image ${id}`,
				alt: "",
				caption: "",
				description: "",
			})),
			total: ids.length * pages,
			pages,
			page,
			per_page: 500,
		}),
		{ status: 200 },
	);
}

function routeContext(path: string, body: unknown, emdash: unknown) {
	return {
		request: new Request(`http://localhost/_emdash/api/import/wordpress-plugin/${path}`, {
			method: "POST",
			headers: { "Content-Type": "application/json", "X-EmDash-Request": "1" },
			body: JSON.stringify(body),
		}),
		locals: { emdash, user: { id: "admin", role: 50 } },
	};
}

// ─── Tests ───────────────────────────────────────────────────────────────────

describe("WordPress Plugin Source — fetch behaviour", () => {
	it("maps non-category/tag taxonomies to customTaxonomies", async () => {
		mockFetch.mockResolvedValueOnce(
			contentResponse([
				makePost({
					taxonomies: {
						category: [{ id: 1, name: "News", slug: "news" }],
						post_tag: [{ id: 2, name: "Update", slug: "update" }],
						genre: [
							{ id: 3, name: "Sci-Fi", slug: "sci-fi" },
							{ id: 4, name: "Fantasy", slug: "fantasy" },
						],
					},
				}),
			]),
		);

		const items = [];
		for await (const item of wordpressPluginSource.fetchContent(
			{ type: "url", url: "https://example.com", token: "test-token" },
			{ postTypes: ["post"] },
		)) {
			items.push(item);
		}

		expect(items).toHaveLength(1);
		expect(items[0]!.categories).toEqual(["news"]);
		expect(items[0]!.tags).toEqual(["update"]);
		expect(items[0]!.customTaxonomies).toEqual({ genre: ["sci-fi", "fantasy"] });
	});

	it("reads the exporter's GMT date as UTC regardless of the server time zone", async () => {
		vi.stubEnv("TZ", "Europe/Zurich");
		try {
			mockFetch.mockResolvedValueOnce(
				contentResponse([
					makePost({ date: "2099-06-01 11:30:00", date_gmt: "2099-06-01 09:30:00" }),
					makePost({ id: 2, date: "2099-06-01 11:30:00", date_gmt: "0000-00-00 00:00:00" }),
					makePost({ id: 3, date: "2099-06-01 11:30:00", date_gmt: "invalid" }),
					makePost({ id: 4, date: "2099-06-01 11:30:00", date_gmt: "2099-06-01T09:30:00Z" }),
					makePost({ id: 5, date: "2099-06-01 11:30:00", date_gmt: "2099-06-01T10:30:00+01:00" }),
				]),
			);

			const items = [];
			for await (const item of wordpressPluginSource.fetchContent(
				{ type: "url", url: "https://example.com", token: "test-token" },
				{ postTypes: ["post"] },
			)) {
				items.push(item);
			}

			expect(items[0]!.date.toISOString()).toBe("2099-06-01T09:30:00.000Z");
			expect(items[1]!.date.toISOString()).toBe(new Date("2099-06-01T11:30:00").toISOString());
			expect(items[2]!.date.toISOString()).toBe(new Date("2099-06-01T11:30:00").toISOString());
			expect(items[3]!.date.toISOString()).toBe("2099-06-01T09:30:00.000Z");
			expect(items[4]!.date.toISOString()).toBe("2099-06-01T09:30:00.000Z");
		} finally {
			vi.unstubAllEnvs();
		}
	});

	it("surfaces custom fields (ACF/meta) as suggested fields with sanitized slugs", async () => {
		const analyzeResponse = {
			...makeAnalyzeResponse(0),
			post_types: [
				{
					name: "event",
					label: "Events",
					label_singular: "Event",
					total: 3,
					by_status: { publish: 3 },
					supports: {},
					taxonomies: [],
					custom_fields: [
						{ key: "event-start_date", count: 3, inferred_type: "datetime", sample: "2026-01-01" },
						{ key: "Ticket Price", count: 3, inferred_type: "number", sample: "25.50" },
						{ key: "venue", count: 2, inferred_type: "weird_type", sample: "Hall A" },
						// Collides with a base field -- must not be duplicated
						{ key: "title", count: 3, inferred_type: "string", sample: "x" },
						// Plugin bookkeeping -- must not be suggested as content fields
						{ key: "wpil_sync_report3", count: 3, inferred_type: "integer", sample: "1" },
						{ key: "rank_math_seo_score", count: 3, inferred_type: "integer", sample: "80" },
						{ key: "entity_same_as", count: 2, inferred_type: "string", sample: "https://x" },
						// Hyphenated variant must be caught too
						{ key: "ampforwp-amp-on-off", count: 3, inferred_type: "string", sample: "default" },
					],
					hierarchical: false,
					has_archive: true,
				},
			],
		};
		mockFetch.mockResolvedValueOnce(new Response(JSON.stringify(analyzeResponse), { status: 200 }));

		const analysis = await wordpressPluginSource.analyze(
			{ type: "url", url: "https://example.com", token: "test-token" },
			{},
		);

		const fields = analysis.postTypes[0]!.requiredFields;
		const bySlug = new Map(fields.map((f) => [f.slug, f]));
		expect(bySlug.get("event_start_date")).toMatchObject({ type: "datetime", required: false });
		expect(bySlug.get("ticket_price")).toMatchObject({ type: "number", label: "Ticket Price" });
		// Unknown inferred types fall back to string
		expect(bySlug.get("venue")).toMatchObject({ type: "string" });
		// Base fields are not duplicated
		expect(fields.filter((f) => f.slug === "title")).toHaveLength(1);
		// Plugin bookkeeping meta is filtered out
		expect(bySlug.has("wpil_sync_report3")).toBe(false);
		expect(bySlug.has("rank_math_seo_score")).toBe(false);
		expect(bySlug.has("entity_same_as")).toBe(false);
		expect(bySlug.has("ampforwp_amp_on_off")).toBe(false);
	});

	it("suggests every field of the ACF field groups assigned to a post type", async () => {
		const field = (name: string, type: string) => ({
			key: `field_${name}`,
			name,
			label: name,
			type,
			required: false,
		});
		const postTypeRule = (value: string, operator = "==") => [
			[{ param: "post_type", operator, value }],
		];
		const analyzeResponse = {
			...makeAnalyzeResponse(0),
			post_types: [
				{
					name: "post",
					label: "Posts",
					label_singular: "Post",
					total: 2,
					by_status: { publish: 2 },
					supports: {},
					taxonomies: [],
					custom_fields: [
						{ key: "subtitle", count: 2, inferred_type: "string", sample: "A subtitle" },
						{ key: "credits", count: 2, inferred_type: "integer", sample: "2" },
						{ key: "credits_0_credit_name", count: 2, inferred_type: "string", sample: "Ada" },
						{ key: "credits_0_credit_role", count: 2, inferred_type: "string", sample: "Author" },
						{ key: "credits_note", count: 2, inferred_type: "string", sample: "Reprint" },
						{ key: "sections_0_heading", count: 2, inferred_type: "string", sample: "Intro" },
						{ key: "authors_0_name", count: 2, inferred_type: "string", sample: "Ada" },
						{ key: "publisher_name", count: 2, inferred_type: "string", sample: "Acme" },
					],
					hierarchical: false,
					has_archive: false,
				},
			],
			acf: [
				{
					key: "group_book",
					title: "Book details",
					location: postTypeRule("post"),
					fields: [
						field("subtitle", "text"),
						field("blurb", "textarea"),
						field("rating", "number"),
						field("featured", "true_false"),
						field("genres", "checkbox"),
						field("related", "relationship"),
						field("credits", "repeater"),
						field("sections", "flexible_content"),
						field("publisher", "group"),
						field("details", "tab"),
					],
				},
				{
					key: "group_page",
					title: "Page details",
					location: postTypeRule("page"),
					fields: [field("hero_text", "text")],
				},
				{
					key: "group_not_post",
					title: "Everything but posts",
					location: postTypeRule("post", "!="),
					fields: [field("banner_text", "text")],
				},
			],
		};
		mockFetch.mockResolvedValueOnce(new Response(JSON.stringify(analyzeResponse), { status: 200 }));

		const analysis = await wordpressPluginSource.analyze(
			{ type: "url", url: "https://example.com", token: "test-token" },
			{},
		);

		const custom = analysis.postTypes[0]!.requiredFields.filter(
			(f) => !["title", "content", "excerpt", "featured_image"].includes(f.slug),
		);
		expect(Object.fromEntries(custom.map((f) => [f.slug, f.type]))).toEqual({
			subtitle: "string",
			blurb: "text",
			rating: "number",
			featured: "boolean",
			genres: "json",
			related: "json",
			credits: "json",
			sections: "json",
			publisher: "json",
			credits_note: "string",
			authors_0_name: "string",
			publisher_name: "string",
		});
	});

	describe("ACF fields in a collection that already exists", () => {
		const acfGroup = (fields: Array<{ name: string; type: string }>) => [
			{
				key: "group_book",
				title: "Book details",
				location: [[{ param: "post_type", operator: "==", value: "post" }]],
				fields: fields.map((f) => ({
					key: `field_${f.name}`,
					label: f.name,
					required: false,
					...f,
				})),
			},
		];
		const analyzeWith = async (
			acf: ReturnType<typeof acfGroup>,
			customFields: Array<{ key: string; inferred_type: string }>,
			existingFields: Record<string, string>,
		) => {
			const analyzeResponse = {
				...makeAnalyzeResponse(0),
				post_types: [
					{
						name: "post",
						label: "Posts",
						label_singular: "Post",
						total: 2,
						by_status: { publish: 2 },
						supports: {},
						taxonomies: [],
						custom_fields: customFields.map((f) => ({ ...f, count: 2, sample: "x" })),
						hierarchical: false,
						has_archive: false,
					},
				],
				acf,
			};
			mockFetch.mockResolvedValueOnce(
				new Response(JSON.stringify(analyzeResponse), { status: 200 }),
			);
			const fields = new Map(
				Object.entries(existingFields).map(([slug, type]) => [slug, { type }]),
			);
			const analysis = await wordpressPluginSource.analyze(
				{ type: "url", url: "https://example.com", token: "test-token" },
				{ getExistingCollections: async () => new Map([["posts", { slug: "posts", fields }]]) },
			);
			return analysis.postTypes[0]!;
		};

		it("keeps the fields an earlier import created from the raw meta", async () => {
			const postType = await analyzeWith(
				acfGroup([
					{ name: "featured", type: "true_false" },
					{ name: "credits", type: "repeater" },
				]),
				[
					{ key: "featured", inferred_type: "integer" },
					{ key: "credits", inferred_type: "integer" },
					{ key: "credits_0_credit_name", inferred_type: "string" },
					{ key: "credits_1_credit_name", inferred_type: "string" },
				],
				{
					title: "string",
					featured: "integer",
					credits: "integer",
					credits_0_credit_name: "string",
				},
			);

			expect(postType.schemaStatus.canImport).toBe(true);
			const types = new Map(postType.requiredFields.map((f) => [f.slug, f.type]));
			expect(types.get("featured")).toBe("integer");
			expect(types.get("credits")).toBe("integer");
			expect(types.get("credits_1_credit_name")).toBe("string");
		});

		const rawMeta: Array<[string, Array<{ key: string; inferred_type: string }>]> = [
			["without", []],
			["with", [{ key: "rating", inferred_type: "integer" }]],
		];
		it.each(rawMeta)(
			"reports an ACF field whose type conflicts with a field the site defined, %s raw meta",
			async (_label, customFields) => {
				const postType = await analyzeWith(
					acfGroup([{ name: "rating", type: "number" }]),
					customFields,
					{ title: "string", rating: "boolean" },
				);

				expect(postType.schemaStatus.canImport).toBe(false);
				expect(postType.schemaStatus.fieldStatus.rating?.status).toBe("type_mismatch");
			},
		);
	});

	it("fetches every media page during analyze, not just the first", async () => {
		mockFetch.mockImplementation((input: RequestInfo | URL) => {
			const url = toUrlString(input);
			if (url.includes("/analyze")) {
				return Promise.resolve(
					new Response(JSON.stringify(makeAnalyzeResponse(3)), { status: 200 }),
				);
			}
			if (url.includes("page=2")) {
				return Promise.resolve(mediaPage(2, 2, [3]));
			}
			return Promise.resolve(mediaPage(1, 2, [1, 2]));
		});

		const analysis = await wordpressPluginSource.analyze(
			{ type: "url", url: "https://example.com", token: "test-token" },
			{},
		);

		expect(analysis.attachments.items.map((a) => a.id)).toEqual([1, 2, 3]);
	});

	it("includes navigation menus from the plugin API in the analysis", async () => {
		mockFetch.mockImplementation((input: RequestInfo | URL) => {
			const url = toUrlString(input);
			if (url.includes("/emdash/v1/analyze")) {
				return Promise.resolve(
					new Response(JSON.stringify(makeAnalyzeResponse(0)), { status: 200 }),
				);
			}
			if (url.includes("menus")) {
				return Promise.resolve(
					new Response(
						JSON.stringify([
							{
								id: 1,
								name: "main-menu",
								label: "Main Menu",
								items: [
									{
										id: 10,
										parent_id: null,
										sort_order: 0,
										type: "custom",
										object: null,
										object_id: null,
										url: "/",
										title: "Home",
										target: null,
										classes: null,
									},
									{
										id: 11,
										parent_id: null,
										sort_order: 1,
										type: "custom",
										object: null,
										object_id: null,
										url: "/about",
										title: "About",
										target: null,
										classes: null,
									},
								],
							},
							{
								id: 2,
								name: "footer",
								label: "Footer",
								items: [
									{
										id: 20,
										parent_id: null,
										sort_order: 0,
										type: "custom",
										object: null,
										object_id: null,
										url: "/privacy",
										title: "Privacy",
										target: null,
										classes: null,
									},
								],
							},
						]),
						{ status: 200 },
					),
				);
			}
			return Promise.resolve(new Response("[]", { status: 200 }));
		});

		const analysis = await wordpressPluginSource.analyze(
			{ type: "url", url: "https://example.com", token: "test-token" },
			{},
		);

		expect(analysis.navMenus).toEqual([
			{ name: "main-menu", label: "Main Menu", itemCount: 2 },
			{ name: "footer", label: "Footer", itemCount: 1 },
		]);
	});

	it("omits navMenus when the plugin has no menus endpoint", async () => {
		mockFetch.mockImplementation((input: RequestInfo | URL) => {
			const url = toUrlString(input);
			if (url.includes("/emdash/v1/analyze")) {
				return Promise.resolve(
					new Response(JSON.stringify(makeAnalyzeResponse(0)), { status: 200 }),
				);
			}
			return Promise.resolve(new Response("Not Found", { status: 404 }));
		});

		const analysis = await wordpressPluginSource.analyze(
			{ type: "url", url: "https://example.com", token: "test-token" },
			{},
		);

		expect(analysis.navMenus).toBeUndefined();
	});

	it("falls back to ?rest_route= when the pretty route 404s (plain permalinks)", async () => {
		mockFetch.mockImplementation((input: RequestInfo | URL) => {
			const url = toUrlString(input);
			if (url.includes("/wp-json/")) {
				return Promise.resolve(new Response("Not Found", { status: 404 }));
			}
			if (url.includes("rest_route=")) {
				return Promise.resolve(contentResponse([makePost()]));
			}
			return Promise.resolve(new Response("Unexpected", { status: 500 }));
		});

		const items = [];
		for await (const item of wordpressPluginSource.fetchContent(
			{ type: "url", url: "https://example.com", token: "test-token" },
			{ postTypes: ["post"] },
		)) {
			items.push(item);
		}

		expect(items).toHaveLength(1);
		expect(items[0]!.slug).toBe("hello");
		expectUserAgentOnAllCalls();
	});

	it("sends an identifying User-Agent header during probe", async () => {
		mockFetch.mockResolvedValueOnce(
			new Response(
				JSON.stringify({
					emdash_exporter: "1.2.0",
					wordpress_version: "6.5",
					site: {
						title: "Test",
						description: "",
						url: "https://example.com",
						home: "https://example.com",
						language: "en",
						timezone: "UTC",
					},
					capabilities: {
						application_passwords: true,
						acf: false,
						yoast: false,
						rankmath: false,
					},
					post_types: [{ name: "post", label: "Posts", count: 1 }],
					media_count: 0,
					endpoints: {},
					auth_instructions: { method: "basic", instructions: "" },
				}),
				{ status: 200 },
			),
		);

		await wordpressPluginSource.probe("https://example.com");
		expectUserAgentOnCall(0);
	});

	it("sends an identifying User-Agent header during analyze", async () => {
		mockFetch.mockResolvedValueOnce(
			new Response(JSON.stringify(makeAnalyzeResponse(0)), { status: 200 }),
		);

		await wordpressPluginSource.analyze(
			{ type: "url", url: "https://example.com", token: "test-token" },
			{},
		);
		expectUserAgentOnCall(0);
	});

	it("sends an identifying User-Agent header during fetchContent", async () => {
		mockFetch.mockResolvedValueOnce(contentResponse([makePost()]));

		for await (const _ of wordpressPluginSource.fetchContent(
			{ type: "url", url: "https://example.com", token: "test-token" },
			{ postTypes: ["post"] },
		)) {
			// consume generator
		}

		expectUserAgentOnCall(0);
	});

	it("sends an identifying User-Agent header during fetchMedia", async () => {
		mockFetch.mockResolvedValueOnce(new Response(new Blob(["pixels"]), { status: 200 }));

		await wordpressPluginSource.fetchMedia("https://example.com/image.jpg", {
			type: "url",
			url: "https://example.com",
		});

		expectUserAgentOnCall(0);
	});

	it("sends the User-Agent on the ?rest_route= fallback during probe", async () => {
		mockFetch.mockImplementation((input: RequestInfo | URL) => {
			const url = toUrlString(input);
			if (url.includes("/wp-json/")) {
				return Promise.resolve(new Response("Not Found", { status: 404 }));
			}
			if (url.includes("rest_route=")) {
				return Promise.resolve(
					new Response(
						JSON.stringify({
							emdash_exporter: "1.2.0",
							wordpress_version: "6.5",
							site: {
								title: "Test",
								description: "",
								url: "https://example.com",
								home: "https://example.com",
								language: "en",
								timezone: "UTC",
							},
							capabilities: {
								application_passwords: true,
								acf: false,
								yoast: false,
								rankmath: false,
							},
							post_types: [{ name: "post", label: "Posts", count: 1 }],
							media_count: 0,
							endpoints: {},
							auth_instructions: { method: "basic", instructions: "" },
						}),
						{ status: 200 },
					),
				);
			}
			return Promise.resolve(new Response("Unexpected", { status: 500 }));
		});

		const result = await wordpressPluginSource.probe("https://example.com");
		expect(result).not.toBeNull();
		expect(result!.detected.siteTitle).toBe("Test");
		expectUserAgentOnAllCalls();
	});

	it("sends the User-Agent on the ?rest_route= fallback during analyze", async () => {
		mockFetch.mockImplementation((input: RequestInfo | URL) => {
			const url = toUrlString(input);
			if (url.includes("/wp-json/")) {
				return Promise.resolve(new Response("Not Found", { status: 404 }));
			}
			if (url.includes("rest_route=")) {
				return Promise.resolve(
					new Response(JSON.stringify(makeAnalyzeResponse(0)), { status: 200 }),
				);
			}
			return Promise.resolve(new Response("Unexpected", { status: 500 }));
		});

		await wordpressPluginSource.analyze(
			{ type: "url", url: "https://example.com", token: "test-token" },
			{},
		);
		expectUserAgentOnAllCalls();
	});
});

describe("WordPress Plugin Source: site settings media", () => {
	it.each([false, true, undefined])(
		"forwards imagePlaceholders=%s while importing logo and favicon",
		async (imagePlaceholders) => {
			const db = await setupTestDatabase();
			mockFetch.mockImplementation((input: RequestInfo | URL) => {
				const url = toUrlString(input);
				if (url.includes("/options")) {
					return Promise.resolve(
						new Response(
							JSON.stringify({
								custom_logo_url: "https://example.com/logo.jpg",
								site_icon_url: "https://example.com/favicon.png",
							}),
						),
					);
				}
				return Promise.resolve(
					new Response(url.includes("favicon") ? PNG_4x4 : JPEG_4x4, {
						status: 200,
						headers: {
							"content-type": url.includes("favicon") ? "image/png" : "image/jpeg",
						},
					}),
				);
			});

			const storage: Pick<Storage, "upload"> = {
				async upload(options) {
					const body =
						options.body instanceof Uint8Array
							? options.body
							: new Uint8Array(options.body as ArrayBuffer);
					return { key: options.key, url: `/media/${options.key}`, size: body.byteLength };
				},
			};
			const request = new Request("http://localhost/_emdash/api/import/wordpress-plugin/execute", {
				method: "POST",
				headers: { "Content-Type": "application/json", "X-EmDash-Request": "1" },
				body: JSON.stringify({
					url: "https://example.com",
					token: "test-token",
					phase: "finalize",
					config: {
						postTypeMappings: { post: { collection: "posts", enabled: true } },
						importMenus: false,
					},
				}),
			});

			try {
				const response = await executeRoute({
					request,
					locals: {
						emdash: {
							db,
							handleContentCreate: vi.fn(),
							storage: storage as Storage,
							config: { imagePlaceholders },
							getManifest: async () => ({ collections: {} }),
						},
						user: { id: "admin", role: 50 },
					},
				} as unknown as APIContext);
				expect(response.status).toBe(200);

				const options = new OptionsRepository(db);
				const logo = await options.get<{ mediaId: string }>("site:logo");
				const favicon = await options.get<{ mediaId: string }>("site:favicon");
				expect(logo?.mediaId).toBeTruthy();
				expect(favicon?.mediaId).toBeTruthy();
				expect(favicon?.mediaId).not.toBe(logo?.mediaId);
				const media = new MediaRepository(db);
				const logoMedia = await media.findById(logo!.mediaId);
				const faviconMedia = await media.findById(favicon!.mediaId);
				expect(logoMedia).toMatchObject({ width: 4, height: 4 });
				expect(faviconMedia).toMatchObject({ width: 4, height: 4 });
				if (imagePlaceholders !== false) {
					expect(logoMedia?.blurhash).toBeTruthy();
					expect(faviconMedia?.blurhash).toBeTruthy();
				} else {
					expect(logoMedia).toMatchObject({ blurhash: null, dominantColor: null });
					expect(faviconMedia).toMatchObject({ blurhash: null, dominantColor: null });
				}
			} finally {
				await teardownTestDatabase(db);
			}
		},
	);
});

describe("WordPress Plugin Source: bot-protection challenges", () => {
	function challengeResponse() {
		return new Response("<!DOCTYPE html><title>Just a moment...</title>", {
			status: 403,
			headers: { "cf-mitigated": "challenge", "content-type": "text/html" },
		});
	}

	beforeEach(() => {
		clearSources();
		registerSource(wordpressPluginSource);
	});

	afterAll(() => {
		clearSources();
	});

	it("rejects analyze with a SiteChallengeError when a challenge page answers", async () => {
		mockFetch.mockImplementation(() => Promise.resolve(challengeResponse()));

		await expect(
			wordpressPluginSource.analyze(
				{ type: "url", url: "https://example.com", token: "test-token" },
				{},
			),
		).rejects.toBeInstanceOf(SiteChallengeError);
	});

	it("marks the probe result as challenged when a challenge page answers", async () => {
		mockFetch.mockImplementation(() => Promise.resolve(challengeResponse()));

		const result = await probeUrl("https://example.com");

		expect(result.isWordPress).toBe(false);
		expect(result.challenged).toBe(true);
	});

	it("does not mark a plain 403 as challenged", async () => {
		mockFetch.mockImplementation(() => Promise.resolve(new Response("Forbidden", { status: 403 })));

		const result = await probeUrl("https://example.com");

		expect(result.isWordPress).toBe(false);
		expect(result.challenged).toBeUndefined();
	});

	it.each([
		[
			"analyze",
			analyzeRoute,
			{ url: "https://example.com", token: "test-token" },
			async () => ({ db: await setupTestDatabase() }),
		],
		[
			"execute",
			executeRoute,
			{
				url: "https://example.com",
				token: "test-token",
				config: { postTypeMappings: { post: { collection: "posts", enabled: true } } },
				phase: "content",
			},
			async () => ({
				db: await setupTestDatabase(),
				handleContentCreate: vi.fn(),
				getManifest: async () => ({ collections: {} }),
			}),
		],
	])(
		"the %s route answers a challenge with WP_SITE_CHALLENGE",
		async (path, route, body, makeEmdash) => {
			mockFetch.mockImplementation(() => Promise.resolve(challengeResponse()));

			// eslint-disable-next-line typescript/no-unsafe-type-assertion -- minimal Astro context
			const response = await route(routeContext(path, body, await makeEmdash()) as any);

			expect(response.status).toBe(502);
			const json = (await response.json()) as { error: { code: string } };
			expect(json.error.code).toBe("WP_SITE_CHALLENGE");
		},
	);

	function challengeOnly(endpoint: string) {
		mockFetch.mockImplementation((input: RequestInfo | URL) => {
			const url = toUrlString(input);
			if (url.includes(`/emdash/v1/${endpoint}`)) return Promise.resolve(challengeResponse());
			if (url.includes("/emdash/v1/analyze")) {
				return Promise.resolve(new Response(JSON.stringify(makeAnalyzeResponse(1))));
			}
			if (url.includes("/emdash/v1/content")) return Promise.resolve(contentResponse([]));
			return Promise.resolve(new Response("[]"));
		});
	}

	it("rejects analyze when only the media list answers with a challenge", async () => {
		challengeOnly("media");

		await expect(
			wordpressPluginSource.analyze(
				{ type: "url", url: "https://example.com", token: "test-token" },
				{},
			),
		).rejects.toBeInstanceOf(SiteChallengeError);
	});

	it("rejects analyze when only the menus endpoint answers with a challenge", async () => {
		challengeOnly("menus");

		await expect(
			wordpressPluginSource.analyze(
				{ type: "url", url: "https://example.com", token: "test-token" },
				{},
			),
		).rejects.toBeInstanceOf(SiteChallengeError);
	});

	it.each([
		["taxonomies", "content", {}],
		["menus", "finalize", {}],
		["options", "finalize", { importMenus: false }],
		["taxonomies", "unchunked", {}],
		["menus", "unchunked", {}],
		["comments", "unchunked", { importMenus: false }],
		["options", "unchunked", { importMenus: false }],
	])(
		"a challenged %s request in the %s import answers with WP_SITE_CHALLENGE",
		async (endpoint, phase, extraConfig) => {
			challengeOnly(endpoint);
			const body = {
				url: "https://example.com",
				token: "test-token",
				config: {
					postTypeMappings: { post: { collection: "posts", enabled: true } },
					...extraConfig,
				},
				...(phase === "unchunked" ? {} : { phase }),
			};
			const emdash = {
				db: await setupTestDatabase(),
				handleContentCreate: vi.fn(),
				getManifest: async () => ({ collections: {} }),
			};

			// eslint-disable-next-line typescript/no-unsafe-type-assertion -- minimal Astro context
			const response = await executeRoute(routeContext("execute", body, emdash) as any);

			expect(response.status).toBe(502);
			const json = (await response.json()) as { error: { code: string } };
			expect(json.error.code).toBe("WP_SITE_CHALLENGE");
		},
	);
});

describe("WordPress Plugin execute: term parents", () => {
	beforeEach(() => {
		clearSources();
		registerSource(wordpressPluginSource);
	});

	afterAll(() => {
		clearSources();
	});

	it("nests categories and terms under their parents when the exporter lists a child first", async () => {
		const db = await setupTestDatabaseWithCollections();
		mockFetch.mockImplementation((input: RequestInfo | URL) => {
			const url = toUrlString(input);
			if (url.includes("/emdash/v1/taxonomies")) {
				return Promise.resolve(
					new Response(
						JSON.stringify([
							{
								name: "category",
								label: "Categories",
								hierarchical: true,
								terms: [
									{ id: 12, name: "Munich", slug: "munich", description: "", parent: 11, count: 1 },
									{
										id: 11,
										name: "Bavaria",
										slug: "bavaria",
										description: "",
										parent: null,
										count: 0,
									},
								],
							},
							{
								name: "region",
								label: "Regions",
								hierarchical: true,
								post_types: ["post"],
								terms: [
									{ id: 22, name: "Alps", slug: "alps", description: "", parent: 21, count: 1 },
									{
										id: 21,
										name: "Europe",
										slug: "europe",
										description: "",
										parent: null,
										count: 0,
									},
								],
							},
						]),
					),
				);
			}
			if (url.includes("/emdash/v1/content")) return Promise.resolve(contentResponse([]));
			return Promise.resolve(new Response("{}", { status: 404 }));
		});
		const body = {
			url: "https://example.com",
			token: "test-token",
			phase: "content",
			config: { postTypeMappings: { post: { collection: "post", enabled: true } } },
		};
		const emdash = {
			db,
			handleContentCreate: vi.fn(),
			getManifest: async () => ({ collections: { post: {} } }),
		};

		try {
			// eslint-disable-next-line typescript/no-unsafe-type-assertion -- minimal Astro context
			const response = await executeRoute(routeContext("execute", body, emdash) as any);
			expect(response.status).toBe(200);

			const repo = new TaxonomyRepository(db);
			const bavaria = await repo.findBySlug("category", "bavaria");
			const munich = await repo.findBySlug("category", "munich");
			expect(bavaria?.parentId).toBeNull();
			expect(munich?.parentId).toBe(bavaria?.translationGroup);
			const europe = await repo.findBySlug("region", "europe");
			const alps = await repo.findBySlug("region", "alps");
			expect(europe?.parentId).toBeNull();
			expect(alps?.parentId).toBe(europe?.translationGroup);
		} finally {
			await teardownTestDatabase(db);
		}
	});
});

describe("WordPress Plugin execute: menus", () => {
	beforeEach(() => {
		clearSources();
		registerSource(wordpressPluginSource);
	});

	afterAll(() => {
		clearSources();
	});

	it.each(["unchunked", "finalize"])(
		"links a menu item to the collection its entry was imported into (%s import)",
		async (phase) => {
			const db = await setupTestDatabaseWithCollections();
			mockFetch.mockImplementation((input: RequestInfo | URL) => {
				const url = toUrlString(input);
				if (url.includes("/emdash/v1/content")) {
					return Promise.resolve(
						contentResponse([makePost({ id: 42, slug: "jane", title: "Jane" })]),
					);
				}
				if (url.includes("/emdash/v1/menus")) {
					return Promise.resolve(
						new Response(
							JSON.stringify([
								{
									id: 1,
									name: "primary",
									label: "Primary",
									items: [
										{
											id: 10,
											parent_id: null,
											sort_order: 0,
											type: "post_type",
											object: "post",
											object_id: 42,
											url: "https://example.com/jane/",
											title: "Jane",
											target: null,
											classes: null,
										},
									],
								},
							]),
						),
					);
				}
				return Promise.resolve(new Response("{}", { status: 404 }));
			});

			let idMap: Record<string, { id: string; collection: string }> | undefined;
			if (phase === "finalize") {
				const created = await handleContentCreate(db, "post", {
					data: { title: "Jane" },
					slug: "jane",
					status: "published",
				});
				if (!created.success) throw new Error("fixture entry was not created");
				idMap = { "42": { id: created.data.item.id, collection: "post" } };
			}
			const body = {
				url: "https://example.com",
				token: "test-token",
				config: { postTypeMappings: { post: { collection: "post", enabled: true } } },
				...(phase === "finalize" ? { phase, idMap } : {}),
			};
			const emdash = {
				db,
				handleContentCreate: (collection: string, input: { data: Record<string, unknown> }) =>
					handleContentCreate(db, collection, input),
				getManifest: async () => ({ collections: { post: {} } }),
			};

			// eslint-disable-next-line typescript/no-unsafe-type-assertion -- minimal Astro context
			const response = await executeRoute(routeContext("execute", body, emdash) as any);

			expect(response.status).toBe(200);
			const menu = await getMenuWithDb("primary", db);
			expect(menu?.items).toEqual([expect.objectContaining({ label: "Jane", url: "/post/jane" })]);
		},
	);
});

describe("WordPress Plugin Source: menu skip reporting", () => {
	it("reports menusSkipped when a same-named menu already exists", async () => {
		const db = await setupTestDatabase();

		await db
			.insertInto("_emdash_menus")
			.values({ id: "existing-menu-id", name: "main-menu", label: "Main Menu" })
			.execute();

		const menus: PluginMenu[] = [
			{
				id: 1,
				name: "main-menu",
				label: "Main Menu",
				items: [
					{
						id: 10,
						parent_id: null,
						sort_order: 0,
						type: "custom",
						object: null,
						object_id: null,
						url: "/",
						title: "Home",
						target: null,
						classes: null,
					},
				],
			},
			{
				id: 2,
				name: "footer",
				label: "Footer",
				items: [
					{
						id: 20,
						parent_id: null,
						sort_order: 0,
						type: "custom",
						object: null,
						object_id: null,
						url: "/privacy",
						title: "Privacy",
						target: null,
						classes: null,
					},
				],
			},
		];

		const result = await importMenusFromPlugin(menus, db, new Map(), new Map());

		expect(result.menusSkipped).toBe(1);
		expect(result.menusCreated).toBe(1);
		expect(result.menuIdMap.get("main-menu")).toBe("existing-menu-id");
		expect(result.menuIdMap.has("footer")).toBe(true);
	});
});
