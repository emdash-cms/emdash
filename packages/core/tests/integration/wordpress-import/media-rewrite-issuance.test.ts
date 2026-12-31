import type { APIContext } from "astro";
import type { Kysely } from "kysely";
import { afterEach, beforeEach, expect, it } from "vitest";

import { importContent as importPluginContent } from "../../../src/astro/routes/api/import/wordpress-plugin/execute.js";
import { importContent as importWxrContent } from "../../../src/astro/routes/api/import/wordpress/execute.js";
import { POST as rewriteUrlsPost } from "../../../src/astro/routes/api/import/wordpress/rewrite-urls.js";
import type { EmDashHandlers, EmDashManifest } from "../../../src/astro/types.js";
import { parseWxrString } from "../../../src/cli/wxr/parser.js";
import { ContentRepository } from "../../../src/database/repositories/content.js";
import { MediaRepository } from "../../../src/database/repositories/media.js";
import type { Database } from "../../../src/database/types.js";
import type { NormalizedItem } from "../../../src/import/types.js";
import {
	readCreatedEntries,
	signCreatedEntries,
} from "../../../src/import/wordpress-rewrite-scope.js";
import type { TaxonomyImportPlan } from "../../../src/import/wxr-taxonomies.js";
import { SchemaRegistry } from "../../../src/schema/registry.js";
import { createTestRuntime, handlersFromRuntime } from "../../utils/mcp-runtime.js";
import {
	describeEachDialect,
	setupForDialectWithCollections,
	teardownForDialect,
	type DialectTestContext,
} from "../../utils/test-db.js";

const ACTOR_ID = "importer";
const REWRITE_BATCH_ID = "11111111-1111-4111-8111-111111111111";
const CONFIG = {
	postTypeMappings: { post: { collection: "post", enabled: true } },
	skipExisting: true,
	rewriteBatchId: REWRITE_BATCH_ID,
};
const EMPTY_TAXONOMY_PLAN: TaxonomyImportPlan = {
	termsCreated: {},
	termsReused: {},
	missingTaxonomies: [],
	termIdByNameAndSlug: new Map(),
	collectionsByTaxonomy: new Map(),
	translationGroupByTermId: new Map(),
};

function makePluginItem(overrides: Partial<NormalizedItem>): NormalizedItem {
	return {
		sourceId: 1,
		postType: "post",
		status: "publish",
		slug: "existing",
		title: "Imported post",
		content: [],
		date: new Date("2026-01-01T00:00:00Z"),
		locale: "en",
		...overrides,
	};
}

async function* items(source: NormalizedItem[]): AsyncGenerator<NormalizedItem> {
	for (const item of source) yield item;
}

function makeWxr(): string {
	return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:wp="http://wordpress.org/export/1.2/">
	<channel>
		<item><title>Existing post</title><wp:post_id>1</wp:post_id><wp:post_type>post</wp:post_type><wp:status>publish</wp:status><wp:post_name>existing</wp:post_name></item>
		<item><title>New post</title><wp:post_id>2</wp:post_id><wp:post_type>post</wp:post_type><wp:status>publish</wp:status><wp:post_name>new</wp:post_name></item>
	</channel>
</rss>`;
}

const splitSite = "https://wordpress.example";
const splitImage = `${splitSite}/wp-content/uploads/photo-a.jpg`;
const splitImageB = `${splitSite}/wp-content/uploads/photo-b.jpg`;
const splitStorageKey = "01MEDIA-photo-a.jpg";
const splitStorageKeyB = "01MEDIA-photo-b.jpg";

function makeSplitWxr(item: string): string {
	return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:wp="http://wordpress.org/export/1.2/">
	<channel><link>${splitSite}</link>${item}</channel>
</rss>`;
}

function splitPost(): string {
	return `<item><title>Split import post</title><wp:post_id>10</wp:post_id><wp:post_type>post</wp:post_type><wp:status>publish</wp:status><wp:post_name>split-import</wp:post_name><content:encoded><![CDATA[<figure class="wp-block-image"><img src="${splitImage}" alt="Photo A" /></figure><figure class="wp-block-image"><img src="${splitImageB}" alt="Photo B" /></figure>]]></content:encoded><excerpt:encoded><![CDATA[Split import excerpt]]></excerpt:encoded></item>`;
}

function splitAttachment(): string {
	return `<item><title>Photo</title><wp:post_id>20</wp:post_id><wp:post_type>attachment</wp:post_type><wp:attachment_url>${splitImageB}</wp:attachment_url></item>`;
}

function rewriteRequest(db: Kysely<Database>, emdash: EmDashHandlers, body: unknown): APIContext {
	const request = new Request("http://localhost/_emdash/api/import/wordpress/rewrite-urls", {
		method: "POST",
		headers: { "content-type": "application/json", "x-emdash-request": "1" },
		body: JSON.stringify(body),
	});
	return {
		request,
		url: new URL(request.url),
		params: {},
		locals: { emdash: { ...emdash, db }, user: { id: ACTOR_ID, role: 50 } },
	} as unknown as APIContext;
}

describeEachDialect("WordPress import media rewrite grant issuance", (dialect) => {
	let ctx: DialectTestContext;
	let emdash: EmDashHandlers;
	let manifest: EmDashManifest;

	beforeEach(async () => {
		ctx = await setupForDialectWithCollections(dialect);
		await new SchemaRegistry(ctx.db).createField("post", {
			slug: "excerpt",
			label: "Excerpt",
			type: "text",
		});
		const runtime = createTestRuntime(ctx.db);
		emdash = handlersFromRuntime(runtime);
		manifest = await emdash.getManifest();
		const existing = await runtime.handleContentCreate("post", {
			slug: "existing",
			locale: "en",
			data: {},
		});
		expect(existing.success).toBe(true);
	});

	afterEach(async () => {
		await teardownForDialect(ctx);
	});

	it("issues grants only for newly created WXR rows", async () => {
		const wxr = await parseWxrString(makeWxr());
		const result = await importWxrContent(
			wxr.posts,
			CONFIG,
			emdash,
			manifest,
			new Map(),
			"en",
			undefined,
			EMPTY_TAXONOMY_PLAN,
			undefined,
			undefined,
			undefined,
			ACTOR_ID,
		);

		expect(result.errors).toEqual([]);
		expect(result.imported).toBe(1);
		expect(result.skipped).toBe(1);
		await expectOnlyNewRowGrant(ctx.db, result.rewriteTokens);
	});

	it.each(["post", "translation", "different group"])(
		"checks a concurrent WXR insert without granting rewrites (%s)",
		async (scenario) => {
			const { posts } = await parseWxrString(makeSplitWxr(splitPost()));
			const repo = new ContentRepository(ctx.db);
			const groups = new Map<string, string>();
			const locale = scenario === "post" ? "en" : "fr";
			const source = await repo.findBySlug("post", "existing", "en");
			if (scenario !== "post") groups.set("group", source!.id);
			const result = await importWxrContent(
				[{ ...posts[0]!, locale, translationGroup: "group" }],
				CONFIG,
				{
					...emdash,
					async handleContentCreate(collection, body) {
						// Commit the other import between the existence check and the insert.
						if (scenario === "different group") {
							await repo.create({
								type: collection,
								slug: "other",
								locale,
								translationOf: source!.id,
								data: {},
							});
						}
						await repo.create({
							type: collection,
							slug: body.slug,
							locale,
							translationOf: scenario === "translation" ? source!.id : undefined,
							data: { title: "Other import" },
						});
						return emdash.handleContentCreate(collection, body);
					},
				},
				manifest,
				new Map(),
				undefined,
				undefined,
				EMPTY_TAXONOMY_PLAN,
				groups,
				undefined,
				undefined,
				ACTOR_ID,
			);

			expect(result.imported).toBe(0);
			expect(result.rewriteTokens).toEqual([]);
			const winner = await repo.findBySlug("post", "split-import", locale);
			expect(winner?.data.title).toBe("Other import");
			if (scenario === "different group") {
				expect(result.errors[0]?.error).toMatch(/translation already exists/i);
				expect(result.skipped).toBe(0);
				expect(groups.get("group")).toBe(source!.id);
			} else {
				expect(result.errors).toEqual([]);
				expect(result.skipped).toBe(1);
				expect(groups.get("group")).toBe(winner?.id);
			}
		},
	);

	it.each(["skip disabled", "trashed"])("keeps WXR slug errors for %s", async (scenario) => {
		const { posts } = await parseWxrString(makeWxr());
		if (scenario === "trashed") {
			const repo = new ContentRepository(ctx.db);
			const existing = await repo.findBySlug("post", "existing", "en");
			await repo.delete("post", existing!.id);
		}
		const result = await importWxrContent(
			[posts[0]!],
			{ ...CONFIG, skipExisting: scenario === "trashed" },
			emdash,
			manifest,
			new Map(),
			"en",
			undefined,
			EMPTY_TAXONOMY_PLAN,
		);
		expect(result.imported).toBe(0);
		expect(result.skipped).toBe(0);
		expect(result.errors).toHaveLength(1);
		expect(result.errors[0]?.error).toMatch(/slug/i);
	});

	it("imports a default-locale WXR post when another language has the same slug", async () => {
		const { posts } = await parseWxrString(makeSplitWxr(splitPost()));
		const repo = new ContentRepository(ctx.db);
		await repo.create({
			type: "post",
			slug: "split-import",
			locale: "fr",
			data: { title: "French" },
		});
		const result = await importWxrContent(
			posts,
			CONFIG,
			emdash,
			manifest,
			new Map(),
			undefined,
			undefined,
			EMPTY_TAXONOMY_PLAN,
		);
		expect(result.errors).toEqual([]);
		expect(result.imported).toBe(1);
		expect(result.skipped).toBe(0);
		expect(await repo.findBySlug("post", "split-import", "en")).not.toBeNull();
		expect((await repo.findBySlug("post", "split-import", "fr"))?.data.title).toBe("French");
	});

	it("retains grants across split WXR parts until the attachment is ready", async () => {
		const first = await parseWxrString(makeSplitWxr(splitPost()));
		const second = await parseWxrString(makeSplitWxr(splitAttachment()));
		expect(first.site.link).toBe(second.site.link);
		expect(second.posts).toHaveLength(0);
		expect(second.attachments).toHaveLength(1);

		const firstResult = await importWxrContent(
			first.posts,
			CONFIG,
			emdash,
			manifest,
			new Map(),
			"en",
			undefined,
			EMPTY_TAXONOMY_PLAN,
			undefined,
			first.site.link,
			undefined,
			ACTOR_ID,
		);
		expect(firstResult.errors).toEqual([]);
		expect(firstResult.imported).toBe(1);
		expect(firstResult.rewriteTokens).toHaveLength(1);

		const attachment = second.attachments[0]!;
		const media = await new MediaRepository(ctx.db).create({
			filename: "photo.jpg",
			mimeType: "image/jpeg",
			size: 10,
			width: 32,
			height: 32,
			blurhash: "split-placeholder",
			storageKey: splitStorageKey,
			status: "ready",
		});
		expect(attachment.url).toBe(splitImageB);

		const response = await rewriteUrlsPost(
			rewriteRequest(ctx.db, emdash, {
				urlMap: { [splitImage]: `/_emdash/api/media/file/${media.storageKey}` },
				rewriteTokens: firstResult.rewriteTokens,
				rewriteBatchId: REWRITE_BATCH_ID,
				metadataOnly: true,
			}),
		);
		expect(response.status).toBe(200);
		const refreshedRewriteTokens = (await response.json()).data.rewriteTokens as string[];
		const mediaB = await new MediaRepository(ctx.db).create({
			filename: "photo-b.jpg",
			mimeType: "image/jpeg",
			size: 10,
			width: 64,
			height: 64,
			blurhash: "split-placeholder-b",
			storageKey: splitStorageKeyB,
			status: "ready",
		});
		const secondResponse = await rewriteUrlsPost(
			rewriteRequest(ctx.db, emdash, {
				urlMap: { [splitImageB]: `/_emdash/api/media/file/${mediaB.storageKey}` },
				rewriteTokens: refreshedRewriteTokens,
				rewriteBatchId: REWRITE_BATCH_ID,
				metadataOnly: true,
			}),
		);
		expect(secondResponse.status).toBe(200);

		const imported = await new ContentRepository(ctx.db).findBySlug("post", "split-import", "en");
		expect(imported).toBeDefined();
		const image = (imported!.data.content as Array<Record<string, unknown>>)[0]!;
		expect(image).toMatchObject({
			_type: "image",
			width: 32,
			height: 32,
			blurhash: "split-placeholder",
			asset: { _ref: media.id, url: `/_emdash/api/media/file/${media.storageKey}` },
		});
		const secondImage = (imported!.data.content as Array<Record<string, unknown>>)[1]!;
		expect(secondImage).toMatchObject({
			width: 64,
			height: 64,
			blurhash: "split-placeholder-b",
			asset: { _ref: mediaB.id },
		});
	});

	it("issues grants only for newly created plugin rows", async () => {
		const result = await importPluginContent(
			items([
				makePluginItem({ sourceId: 1 }),
				makePluginItem({ sourceId: 2, slug: "new", title: "New post" }),
			]),
			CONFIG,
			emdash,
			manifest,
			undefined,
			undefined,
			ACTOR_ID,
		);

		expect(result.result.errors).toEqual([]);
		expect(result.result.imported).toBe(1);
		expect(result.result.skipped).toBe(1);
		await expectOnlyNewRowGrant(ctx.db, result.result.rewriteTokens);
	});

	it("signs and reads more than ten thousand entries in bounded tokens", async () => {
		const entries = new Map(Array.from({ length: 10001 }, (_, i) => [`post:${i}`, i + 1]));
		const tokens = await signCreatedEntries(ctx.db, ACTOR_ID, entries, REWRITE_BATCH_ID);
		expect(tokens.length).toBeGreaterThan(1);
		const read = await readCreatedEntries(ctx.db, ACTOR_ID, tokens, REWRITE_BATCH_ID);
		expect(read.rejected).toBe(0);
		expect(read.entries).toEqual(entries);
	});
});

async function expectOnlyNewRowGrant(
	db: Kysely<Database>,
	grants: string[] | undefined,
): Promise<void> {
	const repo = new ContentRepository(db);
	const existing = await repo.findBySlug("post", "existing", "en");
	const created = await repo.findBySlug("post", "new", "en");
	expect(existing).toBeDefined();
	expect(created).toBeDefined();
	const verified = await readCreatedEntries(db, ACTOR_ID, grants ?? [], REWRITE_BATCH_ID);
	expect(verified.rejected).toBe(0);
	expect(verified.entries).toEqual(new Map([[`post:${created!.id}`, created!.version]]));
	expect(verified.entries.has(`post:${existing!.id}`)).toBe(false);
}
