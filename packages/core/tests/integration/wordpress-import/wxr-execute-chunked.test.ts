import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
	POST as executePost,
	type ImportResult,
} from "../../../src/astro/routes/api/import/wordpress/execute.js";
import { BylineRepository } from "../../../src/database/repositories/byline.js";
import { TaxonomyRepository } from "../../../src/database/repositories/taxonomy.js";
import { SchemaRegistry } from "../../../src/schema/registry.js";
import { handlersFromRuntime, createTestRuntime } from "../../utils/mcp-runtime.js";
import { setupTestDatabase, teardownTestDatabase } from "../../utils/test-db.js";
import type { Harness } from "./wxr-i18n-taxonomies.test.js";

async function setup(): Promise<Harness> {
	const db = await setupTestDatabase();
	const registry = new SchemaRegistry(db);

	await registry.createCollection({
		slug: "post",
		label: "Posts",
		labelSingular: "Post",
	});
	await registry.createField("post", { slug: "title", label: "Title", type: "string" });
	await registry.createField("post", {
		slug: "content",
		label: "Content",
		type: "portableText",
	});
	await registry.createField("post", { slug: "excerpt", label: "Excerpt", type: "text" });

	await db
		.updateTable("_emdash_taxonomy_def_groups")
		.set({ collections: JSON.stringify(["post"]) })
		.where("name", "in", ["category", "tag"])
		.execute();

	const runtime = createTestRuntime(db);
	const emdash = handlersFromRuntime(runtime);
	const manifest = await emdash.getManifest();
	return { db, emdash, manifest };
}

function makeWxr(postCount: number): string {
	const items = Array.from({ length: postCount }, (_, i) => {
		const n = i + 1;
		return `	<item>
			<title>Post ${n}</title>
			<wp:post_id>${n}</wp:post_id>
			<wp:post_type>post</wp:post_type>
			<wp:status>publish</wp:status>
			<wp:post_name>post-${n}</wp:post_name>
			<wp:post_date>2024-01-01 12:00:00</wp:post_date>
			<wp:post_date_gmt>2024-01-01 12:00:00</wp:post_date_gmt>
			<content:encoded><![CDATA[<p>Content ${n}</p>]]></content:encoded>
		</item>`;
	}).join("\n");

	return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:wp="http://wordpress.org/export/1.2/" xmlns:content="http://purl.org/rss/1.0/modules/content/">
	<channel>
		<title>Test Site</title>
		<link>https://example.com</link>
		${items}
	</channel>
</rss>`;
}

function makeWxrWithReusableBlock(): string {
	return makeWxr(0).replace(
		"</channel>",
		`<item>
			<title>Call to action</title>
			<wp:post_id>100</wp:post_id>
			<wp:post_type>wp_block</wp:post_type>
			<wp:status>publish</wp:status>
			<wp:post_name>call-to-action</wp:post_name>
			<content:encoded><![CDATA[<p>Subscribe</p>]]></content:encoded>
		</item>
	</channel>`,
	);
}

function buildFormData(
	wxrText: string,
	extra: {
		phase?: string;
		cursor?: string;
		chunk?: string;
		skipExisting?: boolean;
		rewriteBatchId?: string;
	} = {},
): FormData {
	const formData = new FormData();
	formData.append("file", new File([wxrText], "test.xml", { type: "text/xml" }));
	formData.append(
		"config",
		JSON.stringify({
			postTypeMappings: { post: { collection: "post", enabled: true } },
			skipExisting: extra.skipExisting ?? false,
			rewriteBatchId: extra.rewriteBatchId,
		}),
	);
	if (extra.phase) formData.append("phase", extra.phase);
	if (extra.cursor) formData.append("cursor", extra.cursor);
	if (extra.chunk) formData.append("chunk", extra.chunk);
	return formData;
}

function buildContext(formData: FormData, emdash: Harness["emdash"]) {
	return {
		request: new Request("http://localhost/_emdash/api/import/wordpress/execute", {
			method: "POST",
			headers: { "X-EmDash-Request": "1" },
			body: formData,
		}),
		locals: { emdash, user: { id: "test-admin", role: 50 } },
	};
}

async function prepareChunkedImport(wxr: string, emdash: Harness["emdash"]) {
	const response = await executePost(
		// eslint-disable-next-line typescript/no-unsafe-type-assertion
		buildContext(buildFormData(wxr, { phase: "taxonomy" }), emdash) as any,
	);
	expect(response.status).toBe(200);
	return response.json();
}

describe("WXR execute chunked import", () => {
	let harness: Harness;

	beforeEach(async () => {
		harness = await setup();
	});

	afterEach(async () => {
		await teardownTestDatabase(harness.db);
	});

	it("processes a large WXR in bounded chunks across multiple invocations", async () => {
		const wxr = makeWxr(35);
		const prepared = await prepareChunkedImport(wxr, harness.emdash);

		const firstResponse = await executePost(
			// eslint-disable-next-line typescript/no-unsafe-type-assertion
			buildContext(
				buildFormData(wxr, {
					phase: "content",
					cursor: JSON.stringify(prepared.data.cursor),
					chunk: JSON.stringify(prepared.data.chunk),
				}),
				harness.emdash,
			) as any,
		);
		expect(firstResponse.status).toBe(200);
		const first = await firstResponse.json();
		expect(first.data.result.imported).toBe(30);
		expect(first.data.done).toBe(false);
		expect(first.data.cursor.offset).toBe(30);
		expect(first.data.cursor.source).toMatch(/^[a-f0-9]{64}$/);

		const secondResponse = await executePost(
			// eslint-disable-next-line typescript/no-unsafe-type-assertion
			buildContext(
				buildFormData(wxr, {
					phase: "content",
					cursor: JSON.stringify(first.data.cursor),
					chunk: JSON.stringify(first.data.chunk),
				}),
				harness.emdash,
			) as any,
		);
		expect(secondResponse.status).toBe(200);
		const second = await secondResponse.json();
		expect(second.data.result.imported).toBe(5);
		expect(second.data.done).toBe(true);
		expect(second.data.cursor.offset).toBe(35);

		const rows = await harness.db.selectFrom("ec_post").select("id").execute();
		expect(rows.length).toBe(35);
	});

	it.each(["replay the cursor", "restart the admin batch"])(
		"keeps the guest credit after a lost response: %s",
		async (retry) => {
			const rewriteBatchId = retry === "restart the admin batch" ? crypto.randomUUID() : undefined;
			const unrelated = await new BylineRepository(harness.db).create({
				slug: "guest",
				displayName: "guest",
				isGuest: true,
			});
			const wxr = makeWxr(31).replaceAll("<item>", "<item><dc:creator>guest</dc:creator>");
			const send = async (phase: string, state?: { cursor: unknown; chunk: unknown }) => {
				const form = buildFormData(wxr, {
					phase,
					skipExisting: true,
					rewriteBatchId,
					cursor: JSON.stringify(state?.cursor),
					chunk: JSON.stringify(state?.chunk),
				});
				// eslint-disable-next-line typescript/no-unsafe-type-assertion
				const response = await executePost(buildContext(form, harness.emdash) as any);
				expect(response.status).toBe(200);
				const { data }: { data: { cursor: unknown; chunk: unknown; result: ImportResult } } =
					JSON.parse(await response.text());
				expect(data.result.errors).toEqual([]);
				return data;
			};

			const prepared = await send("taxonomy");
			await send("content", prepared);
			const replay = await send("content", rewriteBatchId ? await send("taxonomy") : prepared);
			expect(replay.result.skipped).toBe(30);
			const last = await send("content", replay);
			expect(last.result.imported).toBe(1);

			const credits: { byline_id: string }[] = await harness.db
				.selectFrom("_emdash_content_bylines")
				.select("byline_id")
				.execute();
			expect(credits).toHaveLength(31);
			const authors = new Set(credits.map((credit) => credit.byline_id));
			expect(authors.size).toBe(1);
			expect(authors.has(unrelated.id)).toBe(false);
		},
	);

	it("credits an unmapped author's posts to one byline across chunks", async () => {
		const wxr = makeWxr(35)
			.replace(
				"<channel>",
				`<channel>
		<wp:author>
			<wp:author_id>1</wp:author_id>
			<wp:author_login><![CDATA[author.one]]></wp:author_login>
			<wp:author_display_name><![CDATA[Author One]]></wp:author_display_name>
		</wp:author>`,
			)
			.replaceAll(
				"<wp:post_type>post</wp:post_type>",
				"<wp:post_type>post</wp:post_type>\n\t\t\t<dc:creator><![CDATA[author.one]]></dc:creator>",
			);
		const prepared = await prepareChunkedImport(wxr, harness.emdash);

		let state = prepared.data;
		do {
			// oxlint-disable-next-line no-await-in-loop -- each chunk continues from the previous cursor
			const response = await executePost(
				// eslint-disable-next-line typescript/no-unsafe-type-assertion
				buildContext(
					buildFormData(wxr, {
						phase: "content",
						cursor: JSON.stringify(state.cursor),
						chunk: JSON.stringify(state.chunk),
					}),
					harness.emdash,
				) as any,
			);
			expect(response.status).toBe(200);
			// oxlint-disable-next-line no-await-in-loop -- sequential chunks
			state = (await response.json()).data;
		} while (!state.done);

		const bylines = await harness.db
			.selectFrom("_emdash_bylines")
			.select(["id", "slug", "display_name"])
			.execute();
		expect(bylines).toEqual([
			{ id: expect.any(String), slug: "authorone", display_name: "Author One" },
		]);
		const credits = await harness.db
			.selectFrom("_emdash_content_bylines")
			.select("byline_id")
			.execute();
		expect(credits).toHaveLength(35);
		expect(new Set(credits.map((credit) => credit.byline_id))).toEqual(new Set([bylines[0]!.id]));
	});

	it("imports reusable blocks during finalization", async () => {
		const wxr = makeWxrWithReusableBlock();
		const prepared = await prepareChunkedImport(wxr, harness.emdash);
		const contentResponse = await executePost(
			// eslint-disable-next-line typescript/no-unsafe-type-assertion
			buildContext(
				buildFormData(wxr, {
					phase: "content",
					cursor: JSON.stringify(prepared.data.cursor),
					chunk: JSON.stringify(prepared.data.chunk),
				}),
				harness.emdash,
			) as any,
		);
		const content = await contentResponse.json();
		expect(content.data.done).toBe(true);

		const finalizeResponse = await executePost(
			// eslint-disable-next-line typescript/no-unsafe-type-assertion
			buildContext(
				buildFormData(wxr, {
					phase: "finalize",
					cursor: JSON.stringify(content.data.cursor),
					chunk: JSON.stringify(content.data.chunk),
				}),
				harness.emdash,
			) as any,
		);
		expect(finalizeResponse.status).toBe(200);
		const finalized = await finalizeResponse.json();
		expect(finalized.data.result.sections).toEqual({ created: 1, skipped: 0 });

		const sections = await harness.db.selectFrom("_emdash_sections").select("slug").execute();
		expect(sections).toEqual([{ slug: "call-to-action" }]);
	});

	it("counts only existing content as skipped, not post types left out of the import", async () => {
		const wxr = makeWxrWithReusableBlock().replace(
			"</channel>",
			`<item>
			<title>Home</title>
			<wp:post_id>200</wp:post_id>
			<wp:post_type>nav_menu_item</wp:post_type>
			<wp:status>publish</wp:status>
			<wp:post_name>home</wp:post_name>
		</item>
		${makeWxr(1).match(/<item>[\s\S]*<\/item>/)?.[0]}
	</channel>`,
		);
		const runImport = async () => {
			const response = await executePost(
				// eslint-disable-next-line typescript/no-unsafe-type-assertion
				buildContext(buildFormData(wxr, { skipExisting: true }), harness.emdash) as any,
			);
			expect(response.status).toBe(200);
			return (await response.json()).data;
		};

		const first = await runImport();
		expect(first).toMatchObject({ imported: 1, skipped: 0 });

		const second = await runImport();
		expect(second).toMatchObject({ imported: 0, skipped: 1 });
	});

	it("schedules future posts and keeps missed schedules as drafts", async () => {
		const wxr = makeWxr(2)
			.replace(
				"<wp:status>publish</wp:status>\n\t\t\t<wp:post_name>post-1</wp:post_name>\n\t\t\t<wp:post_date>2024-01-01 12:00:00</wp:post_date>\n\t\t\t<wp:post_date_gmt>2024-01-01 12:00:00</wp:post_date_gmt>",
				"<wp:status>future</wp:status>\n\t\t\t<wp:post_name>post-1</wp:post_name>\n\t\t\t<wp:post_date>2099-06-01 09:30:00</wp:post_date>\n\t\t\t<wp:post_date_gmt>2099-06-01 09:30:00</wp:post_date_gmt>",
			)
			.replace(
				"<wp:status>publish</wp:status>\n\t\t\t<wp:post_name>post-2</wp:post_name>",
				"<wp:status>future</wp:status>\n\t\t\t<wp:post_name>post-2</wp:post_name>",
			);

		const response = await executePost(
			// eslint-disable-next-line typescript/no-unsafe-type-assertion
			buildContext(buildFormData(wxr), harness.emdash) as any,
		);
		expect(response.status).toBe(200);
		expect((await response.json()).data.errors).toEqual([]);

		const rows = await harness.db
			.selectFrom("ec_post")
			.select(["slug", "status", "scheduled_at"])
			.orderBy("slug")
			.execute();
		expect(rows).toEqual([
			{ slug: "post-1", status: "scheduled", scheduled_at: "2099-06-01T09:30:00.000Z" },
			{ slug: "post-2", status: "draft", scheduled_at: null },
		]);
	});

	it("imports password-protected posts as unscheduled drafts and lists them", async () => {
		const wxr = makeWxr(3)
			.replace(
				"<wp:post_name>post-2</wp:post_name>",
				"<wp:post_name>post-2</wp:post_name>\n\t\t\t<wp:post_password>secret</wp:post_password>",
			)
			.replace(
				"<wp:status>publish</wp:status>\n\t\t\t<wp:post_name>post-3</wp:post_name>\n\t\t\t<wp:post_date>2024-01-01 12:00:00</wp:post_date>\n\t\t\t<wp:post_date_gmt>2024-01-01 12:00:00</wp:post_date_gmt>",
				"<wp:status>future</wp:status>\n\t\t\t<wp:post_name>post-3</wp:post_name>\n\t\t\t<wp:post_password>secret</wp:post_password>\n\t\t\t<wp:post_date>2099-06-01 09:30:00</wp:post_date>\n\t\t\t<wp:post_date_gmt>2099-06-01 09:30:00</wp:post_date_gmt>",
			);

		const response = await executePost(
			// eslint-disable-next-line typescript/no-unsafe-type-assertion
			buildContext(buildFormData(wxr), harness.emdash) as any,
		);
		expect(response.status).toBe(200);
		const { data } = await response.json();
		expect(data.errors).toEqual([]);

		const rows = await harness.db
			.selectFrom("ec_post")
			.select(["id", "slug", "status", "scheduled_at", "published_at"])
			.orderBy("slug")
			.execute();
		expect(rows.map(({ id: _, ...row }) => row)).toEqual([
			{
				slug: "post-1",
				status: "published",
				scheduled_at: null,
				published_at: "2024-01-01T12:00:00.000Z",
			},
			{
				slug: "post-2",
				status: "draft",
				scheduled_at: null,
				published_at: "2024-01-01T12:00:00.000Z",
			},
			{ slug: "post-3", status: "draft", scheduled_at: null, published_at: null },
		]);
		expect(data.passwordProtected).toEqual([
			{ id: rows[1]!.id, collection: "post", title: "Post 2" },
			{ id: rows[2]!.id, collection: "post", title: "Post 3" },
		]);
	});

	it("makes links to the source site relative", async () => {
		const wxr = makeWxr(1).replace(
			"<p>Content 1</p>",
			'<p><a href="https://example.com/2008/09/01/sample-page/">Sample</a> and <a href="https://other.example/">other</a></p>',
		);

		for (const phase of [undefined, "content"]) {
			// oxlint-disable-next-line no-await-in-loop -- each phase imports into a fresh table
			await harness.db.deleteFrom("ec_post").execute();
			// oxlint-disable-next-line no-await-in-loop -- sequential import phases
			const prepared = phase ? await prepareChunkedImport(wxr, harness.emdash) : undefined;
			// oxlint-disable-next-line no-await-in-loop -- sequential import phases
			const response = await executePost(
				// eslint-disable-next-line typescript/no-unsafe-type-assertion
				buildContext(
					buildFormData(
						wxr,
						prepared
							? {
									phase,
									cursor: JSON.stringify(prepared.data.cursor),
									chunk: JSON.stringify(prepared.data.chunk),
								}
							: {},
					),
					harness.emdash,
				) as any,
			);
			expect(response.status).toBe(200);

			// oxlint-disable-next-line no-await-in-loop -- sequential import phases
			const row = await harness.db
				.selectFrom("ec_post")
				.select("content")
				.executeTakeFirstOrThrow();
			const hrefs = JSON.parse(String(row.content))
				.flatMap((block: { markDefs?: { href?: string }[] }) => block.markDefs ?? [])
				.map((def: { href?: string }) => def.href);
			expect(hrefs, phase ?? "single request").toEqual([
				"/2008/09/01/sample-page/",
				"https://other.example/",
			]);
		}
	});

	it("links Polylang translations and keeps their categories per language across chunks", async () => {
		// The Ukrainian post is the last of the first chunk and its English
		// translation opens the second.
		const item = (id: number, lang: string, slug: string, category: string) => `<item>
			<title>${slug}</title>
			<wp:post_id>${id}</wp:post_id>
			<wp:post_type>post</wp:post_type>
			<wp:status>publish</wp:status>
			<wp:post_name>${slug}</wp:post_name>
			<category domain="language" nicename="${lang}"><![CDATA[${lang}]]></category>
			<category domain="post_translations" nicename="pll_65a1b2c3d4e5f"><![CDATA[pll_65a1b2c3d4e5f]]></category>
			<category domain="category" nicename="${category}"><![CDATA[${category}]]></category>
		</item>`;
		const wxr = makeWxr(29)
			.replace(
				"<channel>",
				`<channel>
		<wp:category>
			<wp:term_id>101</wp:term_id>
			<wp:category_nicename>novyny</wp:category_nicename>
			<wp:cat_name><![CDATA[Новини]]></wp:cat_name>
		</wp:category>
		<wp:category>
			<wp:term_id>108</wp:term_id>
			<wp:category_nicename>news</wp:category_nicename>
			<wp:cat_name><![CDATA[News]]></wp:cat_name>
		</wp:category>
		<wp:term>
			<wp:term_id>105</wp:term_id>
			<wp:term_taxonomy>term_translations</wp:term_taxonomy>
			<wp:term_slug>pll_65a1b2c3d4f60</wp:term_slug>
			<wp:term_name><![CDATA[pll_65a1b2c3d4f60]]></wp:term_name>
			<wp:term_description><![CDATA[a:2:{s:2:"uk";i:101;s:2:"en";i:108;}]]></wp:term_description>
		</wp:term>
		<wp:term>
			<wp:term_id>160</wp:term_id>
			<wp:term_taxonomy>post_translations</wp:term_taxonomy>
			<wp:term_slug>pll_65a1b2c3d4e5f</wp:term_slug>
			<wp:term_name><![CDATA[pll_65a1b2c3d4e5f]]></wp:term_name>
			<wp:term_description><![CDATA[a:2:{s:2:"uk";i:130;s:2:"en";i:131;}]]></wp:term_description>
		</wp:term>`,
			)
			.replace(
				"</channel>",
				`${item(130, "uk", "novyny-muzeiu", "novyny")}
		${item(131, "en", "museum-news", "news")}
	</channel>`,
			);

		const prepared = await prepareChunkedImport(wxr, harness.emdash);
		expect(prepared.data.result.taxonomies.missingTaxonomies).toEqual([]);
		let state = prepared.data;
		do {
			// oxlint-disable-next-line no-await-in-loop -- each chunk continues from the previous cursor
			const response = await executePost(
				// eslint-disable-next-line typescript/no-unsafe-type-assertion
				buildContext(
					buildFormData(wxr, {
						phase: "content",
						cursor: JSON.stringify(state.cursor),
						chunk: JSON.stringify(state.chunk),
					}),
					harness.emdash,
				) as any,
			);
			expect(response.status).toBe(200);
			// oxlint-disable-next-line no-await-in-loop -- sequential chunks
			state = (await response.json()).data;
		} while (!state.done);

		const posts = await harness.db
			.selectFrom("ec_post")
			.select(["id", "locale", "translation_group"])
			.where("slug", "in", ["novyny-muzeiu", "museum-news"])
			.orderBy("locale")
			.execute();
		expect(posts.map((post) => post.locale)).toEqual(["en", "uk"]);
		expect(posts[0]?.translation_group).toBe(posts[1]?.translation_group);

		const categories = await harness.db
			.selectFrom("taxonomies")
			.select(["slug", "label", "locale"])
			.where("name", "=", "category")
			.orderBy("locale")
			.execute();
		expect(categories).toEqual([
			{ slug: "news", label: "News", locale: "en" },
			{ slug: "novyny", label: "Новини", locale: "uk" },
		]);
		const repo = new TaxonomyRepository(harness.db);
		for (const post of posts) {
			// oxlint-disable-next-line no-await-in-loop -- one lookup per locale
			const shown = await repo.getTermsForEntry("post", post.id, "category", post.locale);
			expect(shown.map((term) => term.label)).toEqual([post.locale === "uk" ? "Новини" : "News"]);
		}
	});

	it("reports a taxonomy conflict as 409 with or without the taxonomy phase", async () => {
		const wxr = makeWxr(0).replace(
			"<channel>",
			`<channel>
		<wp:category>
			<wp:term_id>101</wp:term_id>
			<wp:category_nicename>novyny</wp:category_nicename>
			<wp:cat_name><![CDATA[Новини]]></wp:cat_name>
		</wp:category>
		<wp:category>
			<wp:term_id>108</wp:term_id>
			<wp:category_nicename>news</wp:category_nicename>
			<wp:cat_name><![CDATA[News]]></wp:cat_name>
		</wp:category>
		<wp:term>
			<wp:term_id>105</wp:term_id>
			<wp:term_taxonomy>term_translations</wp:term_taxonomy>
			<wp:term_slug>pll_65a1b2c3d4f60</wp:term_slug>
			<wp:term_name><![CDATA[pll_65a1b2c3d4f60]]></wp:term_name>
			<wp:term_description><![CDATA[a:2:{s:2:"uk";i:101;s:2:"en";i:108;}]]></wp:term_description>
		</wp:term>`,
		);
		// The two translations already exist, each in a group of its own.
		const repo = new TaxonomyRepository(harness.db);
		await repo.create({ name: "category", slug: "novyny", label: "Новини", locale: "uk" });
		await repo.create({ name: "category", slug: "news", label: "News", locale: "en" });
		const execute = async (extra: { phase?: string } = {}) => {
			const response = await executePost(
				// eslint-disable-next-line typescript/no-unsafe-type-assertion
				buildContext(buildFormData(wxr, extra), harness.emdash) as any,
			);
			return { status: response.status, body: await response.json() };
		};

		const chunked = await execute({ phase: "taxonomy" });
		expect(chunked.status).toBe(409);
		expect(chunked.body.error.code).toBe("WXR_IMPORT_TAXONOMY_CONFLICT");
		expect(chunked.body.error.message).toMatch(/"category\/novyny".*"category\/news"/);
		expect(await execute()).toEqual(chunked);
	});

	it("rejects a cursor when the WXR file changes", async () => {
		const wxr = makeWxr(35);
		const prepared = await prepareChunkedImport(wxr, harness.emdash);

		const response = await executePost(
			// eslint-disable-next-line typescript/no-unsafe-type-assertion
			buildContext(
				buildFormData(makeWxr(36), {
					phase: "content",
					cursor: JSON.stringify(prepared.data.cursor),
					chunk: JSON.stringify(prepared.data.chunk),
				}),
				harness.emdash,
			) as any,
		);
		expect(response.status).toBe(409);
		const body = await response.json();
		expect(body.error.code).toBe("WXR_IMPORT_SOURCE_CHANGED");
	});

	it("rejects out-of-range cursors", async () => {
		const wxr = makeWxr(1);
		const prepared = await prepareChunkedImport(wxr, harness.emdash);
		const cursor = { ...prepared.data.cursor, offset: 30 };

		const response = await executePost(
			// eslint-disable-next-line typescript/no-unsafe-type-assertion
			buildContext(
				buildFormData(wxr, { phase: "content", cursor: JSON.stringify(cursor) }),
				harness.emdash,
			) as any,
		);
		expect(response.status).toBe(400);
		const body = await response.json();
		expect(body.error.code).toBe("VALIDATION_ERROR");
	});

	it("rejects single-shot imports that exceed the per-invocation budget", async () => {
		const wxr = makeWxr(35);
		const response = await executePost(
			// eslint-disable-next-line typescript/no-unsafe-type-assertion
			buildContext(buildFormData(wxr), harness.emdash) as any,
		);
		expect(response.status).toBe(413);
		const body = await response.json();
		expect(body.error.code).toBe("WXR_IMPORT_TOO_LARGE");
	});
});
