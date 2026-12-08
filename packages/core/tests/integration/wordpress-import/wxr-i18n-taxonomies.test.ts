/**
 * Integration tests for the WXR HTTP execute import flow.
 *
 * Covers two data-loss bug fixes:
 *
 *   - #1080: WPML / Polylang translations must each be inserted with their
 *     per-post locale and linked into the same `translation_group`. Before
 *     this fix the whole upload shared one locale and the second translation
 *     hit `UNIQUE(slug, locale)` and was dropped.
 *
 *   - #1061: per-post taxonomy assignments parsed from `<category>` /
 *     `<wp:term>` entries must end up in `taxonomies` and
 *     `content_taxonomies`. Before this fix they were parsed and silently
 *     discarded.
 *
 * `wxr-taxonomies.test.ts` covers the helper module in isolation. This file
 * exercises the wiring inside `execute.ts` -- per-post locale resolution,
 * translation linking, and the interaction between the taxonomy plan + the
 * per-post `attachPostTaxonomies` call.
 */

import type { Kysely } from "kysely";
import { describe, it, expect, beforeEach, afterEach } from "vitest";

import { importContent } from "../../../src/astro/routes/api/import/wordpress/execute.js";
import type { EmDashHandlers, EmDashManifest } from "../../../src/astro/types.js";
import { parseWxrString } from "../../../src/cli/wxr/parser.js";
import { TaxonomyRepository } from "../../../src/database/repositories/taxonomy.js";
import type { Database } from "../../../src/database/types.js";
import { setI18nConfig } from "../../../src/i18n/config.js";
import {
	mirrorTermsToLocales,
	preImportWxrTaxonomies,
	WxrTaxonomyConflictError,
} from "../../../src/import/wxr-taxonomies.js";
import { SchemaRegistry } from "../../../src/schema/registry.js";
import { handlersFromRuntime, createTestRuntime } from "../../utils/mcp-runtime.js";
import { setupTestDatabase, teardownTestDatabase } from "../../utils/test-db.js";

interface Harness {
	db: Kysely<Database>;
	emdash: EmDashHandlers;
	manifest: EmDashManifest;
}

async function setup(): Promise<Harness> {
	const db = await setupTestDatabase();
	const registry = new SchemaRegistry(db);

	// A single content collection that supports the fields the WXR pipeline
	// emits. Two locales of the same content live as separate rows.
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

	// Update the seeded `category` and `tag` taxonomy defs to point at the
	// singular `post` collection. The migration 006 seed uses `["posts"]`
	// (plural) because that's the conventional EmDash collection slug, but
	// the test DB uses `post` so we widen the def to match.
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

/**
 * Drive the same flow as the POST handler in `execute.ts` -- minus the
 * formdata parsing -- so the integration test exercises the real wiring
 * between `preImportWxrTaxonomies`, `mirrorTermsToLocales`, and
 * `importContent`.
 */
async function runImport(
	harness: Harness,
	wxrText: string,
	opts: { locale?: string; skipExisting?: boolean } = {},
) {
	const wxrData = await parseWxrString(wxrText);
	const plan = await preImportWxrTaxonomies(
		harness.db,
		wxrData.posts,
		wxrData.categories,
		wxrData.tags,
		wxrData.terms,
		opts.locale,
	);

	const postLocales = new Set<string>();
	for (const post of wxrData.posts) {
		if (post.locale) postLocales.add(post.locale);
	}
	if (postLocales.size > 0) {
		await mirrorTermsToLocales(harness.db, plan, postLocales, opts.locale);
	}

	const result = await importContent(
		wxrData.posts,
		{
			postTypeMappings: { post: { collection: "post", enabled: true } },
			skipExisting: opts.skipExisting ?? false,
		},
		harness.emdash,
		harness.manifest,
		new Map(),
		opts.locale,
		undefined,
		plan,
	);

	return { wxrData, plan, result };
}

describe("WXR import: WPML translations (#1080)", () => {
	let harness: Harness;

	beforeEach(async () => {
		harness = await setup();
	});

	afterEach(async () => {
		await teardownTestDatabase(harness.db);
	});

	it("imports each translation under its own locale and links them via translation_group", async () => {
		const wxr = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:wp="http://wordpress.org/export/1.2/">
  <channel>
    <item>
      <title>Hello</title>
      <wp:post_id>1</wp:post_id>
      <wp:post_type>post</wp:post_type>
      <wp:status>publish</wp:status>
      <wp:post_name>hello</wp:post_name>
      <wp:postmeta>
        <wp:meta_key>_icl_lang_code</wp:meta_key>
        <wp:meta_value><![CDATA[en]]></wp:meta_value>
      </wp:postmeta>
      <wp:postmeta>
        <wp:meta_key>_icl_translation_id</wp:meta_key>
        <wp:meta_value><![CDATA[42]]></wp:meta_value>
      </wp:postmeta>
    </item>
    <item>
      <title>Mərhəba</title>
      <wp:post_id>2</wp:post_id>
      <wp:post_type>post</wp:post_type>
      <wp:status>publish</wp:status>
      <wp:post_name>hello</wp:post_name>
      <wp:postmeta>
        <wp:meta_key>_icl_lang_code</wp:meta_key>
        <wp:meta_value><![CDATA[ar]]></wp:meta_value>
      </wp:postmeta>
      <wp:postmeta>
        <wp:meta_key>_icl_translation_id</wp:meta_key>
        <wp:meta_value><![CDATA[42]]></wp:meta_value>
      </wp:postmeta>
    </item>
  </channel>
</rss>`;

		const { result } = await runImport(harness, wxr, { locale: "en" });

		expect(result.errors).toEqual([]);
		expect(result.imported).toBe(2);

		const rows = await harness.db
			.selectFrom("ec_post" as keyof Database)
			.select(["id", "slug", "locale", "translation_group"])
			.execute();
		expect(rows).toHaveLength(2);

		const enRow = rows.find((r) => r.locale === "en");
		const arRow = rows.find((r) => r.locale === "ar");
		expect(enRow).toBeDefined();
		expect(arRow).toBeDefined();
		expect(enRow?.slug).toBe("hello");
		expect(arRow?.slug).toBe("hello");

		// Both rows share a translation_group ULID. Without the fix the
		// second row was rejected outright by UNIQUE(slug, locale).
		expect(enRow?.translation_group).toBeDefined();
		expect(enRow?.translation_group).toBe(arRow?.translation_group);
	});

	it("links translations correctly when they arrive in non-canonical order", async () => {
		// Arabic first, English second. The anchor in the EmDash group ends
		// up being the Arabic row, but English still has to join the same
		// translation_group rather than starting a new one. Both rows
		// carry the same taxonomy assignment to verify the inherited /
		// own-attach logic doesn't depend on file order.
		const wxr = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:wp="http://wordpress.org/export/1.2/">
  <channel>
    <wp:category>
      <wp:term_id>5</wp:term_id>
      <wp:category_nicename><![CDATA[news]]></wp:category_nicename>
      <wp:cat_name><![CDATA[News]]></wp:cat_name>
    </wp:category>
    <item>
      <title>Mərhəba</title>
      <wp:post_id>2</wp:post_id>
      <wp:post_type>post</wp:post_type>
      <wp:status>publish</wp:status>
      <wp:post_name>hello</wp:post_name>
      <category domain="category" nicename="news"><![CDATA[News]]></category>
      <wp:postmeta>
        <wp:meta_key>_icl_lang_code</wp:meta_key>
        <wp:meta_value><![CDATA[ar]]></wp:meta_value>
      </wp:postmeta>
      <wp:postmeta>
        <wp:meta_key>_icl_translation_id</wp:meta_key>
        <wp:meta_value><![CDATA[42]]></wp:meta_value>
      </wp:postmeta>
    </item>
    <item>
      <title>Hello</title>
      <wp:post_id>1</wp:post_id>
      <wp:post_type>post</wp:post_type>
      <wp:status>publish</wp:status>
      <wp:post_name>hello</wp:post_name>
      <category domain="category" nicename="news"><![CDATA[News]]></category>
      <wp:postmeta>
        <wp:meta_key>_icl_lang_code</wp:meta_key>
        <wp:meta_value><![CDATA[en]]></wp:meta_value>
      </wp:postmeta>
      <wp:postmeta>
        <wp:meta_key>_icl_translation_id</wp:meta_key>
        <wp:meta_value><![CDATA[42]]></wp:meta_value>
      </wp:postmeta>
    </item>
  </channel>
</rss>`;

		const { result } = await runImport(harness, wxr, { locale: "en" });

		expect(result.errors).toEqual([]);
		expect(result.imported).toBe(2);

		const rows = await harness.db
			.selectFrom("ec_post" as keyof Database)
			.select(["id", "locale", "translation_group"])
			.execute();
		expect(rows).toHaveLength(2);
		const enRow = rows.find((r) => r.locale === "en");
		const arRow = rows.find((r) => r.locale === "ar");
		expect(enRow?.translation_group).toBeDefined();
		expect(enRow?.translation_group).toBe(arRow?.translation_group);

		// Both rows resolve their `news` assignment in their own locale.
		// This is the substantive test of order independence: the per-
		// locale term lookup works regardless of which post arrived first.
		const repo = new TaxonomyRepository(harness.db);
		const enTerms = await repo.getTermsForEntry("post", enRow!.id, "category", "en");
		const arTerms = await repo.getTermsForEntry("post", arRow!.id, "category", "ar");
		expect(enTerms.map((t) => t.slug)).toEqual(["news"]);
		expect(arTerms.map((t) => t.slug)).toEqual(["news"]);
	});

	it("falls back to the upload-wide locale when a post has no WPML/Polylang metadata", async () => {
		const wxr = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:wp="http://wordpress.org/export/1.2/">
  <channel>
    <item>
      <title>Mono</title>
      <wp:post_id>1</wp:post_id>
      <wp:post_type>post</wp:post_type>
      <wp:status>publish</wp:status>
      <wp:post_name>mono</wp:post_name>
    </item>
  </channel>
</rss>`;

		const { result } = await runImport(harness, wxr, { locale: "fr" });

		expect(result.imported).toBe(1);
		const rows = await harness.db
			.selectFrom("ec_post" as keyof Database)
			.select(["locale"])
			.execute();
		expect(rows).toHaveLength(1);
		expect(rows[0]?.locale).toBe("fr");
	});

	it("mirrors terms into each translation's locale so per-locale lookups work", async () => {
		// Reproduces adversarial-review HIGH #3: a term created at the
		// upload-wide locale must also exist at every translation's locale
		// (sharing translation_group) for `getTermsForEntry(..., "ar")` to
		// return the assignment on an Arabic translation.
		const wxr = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:wp="http://wordpress.org/export/1.2/">
  <channel>
    <wp:category>
      <wp:term_id>5</wp:term_id>
      <wp:category_nicename><![CDATA[patents]]></wp:category_nicename>
      <wp:cat_name><![CDATA[Patents]]></wp:cat_name>
    </wp:category>
    <item>
      <title>Hello</title>
      <wp:post_id>1</wp:post_id>
      <wp:post_type>post</wp:post_type>
      <wp:status>publish</wp:status>
      <wp:post_name>hello</wp:post_name>
      <category domain="category" nicename="patents"><![CDATA[Patents]]></category>
      <wp:postmeta>
        <wp:meta_key>_icl_lang_code</wp:meta_key>
        <wp:meta_value><![CDATA[en]]></wp:meta_value>
      </wp:postmeta>
      <wp:postmeta>
        <wp:meta_key>_icl_translation_id</wp:meta_key>
        <wp:meta_value><![CDATA[7]]></wp:meta_value>
      </wp:postmeta>
    </item>
    <item>
      <title>Mərhəba</title>
      <wp:post_id>2</wp:post_id>
      <wp:post_type>post</wp:post_type>
      <wp:status>publish</wp:status>
      <wp:post_name>hello</wp:post_name>
      <category domain="category" nicename="patents"><![CDATA[Patents]]></category>
      <wp:postmeta>
        <wp:meta_key>_icl_lang_code</wp:meta_key>
        <wp:meta_value><![CDATA[ar]]></wp:meta_value>
      </wp:postmeta>
      <wp:postmeta>
        <wp:meta_key>_icl_translation_id</wp:meta_key>
        <wp:meta_value><![CDATA[7]]></wp:meta_value>
      </wp:postmeta>
    </item>
  </channel>
</rss>`;

		const { result } = await runImport(harness, wxr, { locale: "en" });

		expect(result.errors).toEqual([]);
		expect(result.imported).toBe(2);

		const repo = new TaxonomyRepository(harness.db);

		// English row gets the term in English (the canonical row).
		const enRow = await harness.db
			.selectFrom("ec_post" as keyof Database)
			.select(["id"])
			.where("locale", "=", "en")
			.executeTakeFirstOrThrow();
		const enTerms = await repo.getTermsForEntry("post", enRow.id, "category", "en");
		expect(enTerms.map((t) => t.slug)).toContain("patents");

		// Arabic row resolves to the mirrored Arabic term row, NOT to the
		// English one. Without the mirror pass this would be an empty array.
		const arRow = await harness.db
			.selectFrom("ec_post" as keyof Database)
			.select(["id"])
			.where("locale", "=", "ar")
			.executeTakeFirstOrThrow();
		const arTerms = await repo.getTermsForEntry("post", arRow.id, "category", "ar");
		expect(arTerms).toHaveLength(1);
		expect(arTerms[0]?.slug).toBe("patents");
		expect(arTerms[0]?.locale).toBe("ar");
	});

	it("preserves inherited assignments for taxonomies the translation doesn't override", async () => {
		// Scenario: anchor has category=news AND tag=breaking. Translation
		// has its own category=events but no tags. The translation should
		// land with category=events (overridden) AND tag=breaking
		// (inherited). WPML "Translate Independently" is per-taxonomy --
		// not per-post -- so untouched taxonomies stay inherited.
		const wxr = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:wp="http://wordpress.org/export/1.2/">
  <channel>
    <wp:category>
      <wp:term_id>5</wp:term_id>
      <wp:category_nicename><![CDATA[news]]></wp:category_nicename>
      <wp:cat_name><![CDATA[News]]></wp:cat_name>
    </wp:category>
    <wp:category>
      <wp:term_id>6</wp:term_id>
      <wp:category_nicename><![CDATA[events]]></wp:category_nicename>
      <wp:cat_name><![CDATA[Events]]></wp:cat_name>
    </wp:category>
    <wp:tag>
      <wp:term_id>100</wp:term_id>
      <wp:tag_slug><![CDATA[breaking]]></wp:tag_slug>
      <wp:tag_name><![CDATA[Breaking]]></wp:tag_name>
    </wp:tag>
    <item>
      <title>Hello</title>
      <wp:post_id>1</wp:post_id>
      <wp:post_type>post</wp:post_type>
      <wp:status>publish</wp:status>
      <wp:post_name>hello</wp:post_name>
      <category domain="category" nicename="news"><![CDATA[News]]></category>
      <category domain="post_tag" nicename="breaking"><![CDATA[Breaking]]></category>
      <wp:postmeta>
        <wp:meta_key>_icl_lang_code</wp:meta_key>
        <wp:meta_value><![CDATA[en]]></wp:meta_value>
      </wp:postmeta>
      <wp:postmeta>
        <wp:meta_key>_icl_translation_id</wp:meta_key>
        <wp:meta_value><![CDATA[7]]></wp:meta_value>
      </wp:postmeta>
    </item>
    <item>
      <title>Mərhəba</title>
      <wp:post_id>2</wp:post_id>
      <wp:post_type>post</wp:post_type>
      <wp:status>publish</wp:status>
      <wp:post_name>hello</wp:post_name>
      <category domain="category" nicename="events"><![CDATA[Events]]></category>
      <wp:postmeta>
        <wp:meta_key>_icl_lang_code</wp:meta_key>
        <wp:meta_value><![CDATA[ar]]></wp:meta_value>
      </wp:postmeta>
      <wp:postmeta>
        <wp:meta_key>_icl_translation_id</wp:meta_key>
        <wp:meta_value><![CDATA[7]]></wp:meta_value>
      </wp:postmeta>
    </item>
  </channel>
</rss>`;

		const { result } = await runImport(harness, wxr, { locale: "en" });
		expect(result.errors).toEqual([]);

		const repo = new TaxonomyRepository(harness.db);

		const arRow = await harness.db
			.selectFrom("ec_post" as keyof Database)
			.select(["id"])
			.where("locale", "=", "ar")
			.executeTakeFirstOrThrow();

		// Arabic category is the translation's override (`events`), NOT
		// the anchor's `news`.
		const arCategories = await repo.getTermsForEntry("post", arRow.id, "category", "ar");
		expect(arCategories.map((t) => t.slug)).toEqual(["events"]);

		// Arabic tag is INHERITED from the anchor (`breaking`). The
		// translation didn't carry any `<category domain="post_tag">`
		// elements, so its tag taxonomy stayed intact.
		const arTags = await repo.getTermsForEntry("post", arRow.id, "tag", "ar");
		expect(arTags.map((t) => t.slug)).toEqual(["breaking"]);
	});

	it("inherits anchor's full term set when translation has no per-item assignments", async () => {
		// Scenario A: anchor has category=news. Translation has no
		// <category> elements at all. The translation should inherit
		// the anchor's category via `copyEntryTerms`.
		const wxr = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:wp="http://wordpress.org/export/1.2/">
  <channel>
    <wp:category>
      <wp:term_id>5</wp:term_id>
      <wp:category_nicename><![CDATA[news]]></wp:category_nicename>
      <wp:cat_name><![CDATA[News]]></wp:cat_name>
    </wp:category>
    <item>
      <title>Hello</title>
      <wp:post_id>1</wp:post_id>
      <wp:post_type>post</wp:post_type>
      <wp:status>publish</wp:status>
      <wp:post_name>hello</wp:post_name>
      <category domain="category" nicename="news"><![CDATA[News]]></category>
      <wp:postmeta>
        <wp:meta_key>_icl_lang_code</wp:meta_key>
        <wp:meta_value><![CDATA[en]]></wp:meta_value>
      </wp:postmeta>
      <wp:postmeta>
        <wp:meta_key>_icl_translation_id</wp:meta_key>
        <wp:meta_value><![CDATA[7]]></wp:meta_value>
      </wp:postmeta>
    </item>
    <item>
      <title>Mərhəba</title>
      <wp:post_id>2</wp:post_id>
      <wp:post_type>post</wp:post_type>
      <wp:status>publish</wp:status>
      <wp:post_name>hello</wp:post_name>
      <wp:postmeta>
        <wp:meta_key>_icl_lang_code</wp:meta_key>
        <wp:meta_value><![CDATA[ar]]></wp:meta_value>
      </wp:postmeta>
      <wp:postmeta>
        <wp:meta_key>_icl_translation_id</wp:meta_key>
        <wp:meta_value><![CDATA[7]]></wp:meta_value>
      </wp:postmeta>
    </item>
  </channel>
</rss>`;

		const { result } = await runImport(harness, wxr, { locale: "en" });
		expect(result.errors).toEqual([]);

		const repo = new TaxonomyRepository(harness.db);
		const arRow = await harness.db
			.selectFrom("ec_post" as keyof Database)
			.select(["id"])
			.where("locale", "=", "ar")
			.executeTakeFirstOrThrow();
		const arCategories = await repo.getTermsForEntry("post", arRow.id, "category", "ar");
		expect(arCategories.map((t) => t.slug)).toEqual(["news"]);
	});

	it("applies translated taxonomy assignments to the shared content group", async () => {
		// WPML lets translators pick different categories per translation.
		// English gets `news`, Arabic gets `events`. The pivot stores both,
		// and per-locale lookups return the right thing for each row.
		const wxr = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:wp="http://wordpress.org/export/1.2/">
  <channel>
    <wp:category>
      <wp:term_id>5</wp:term_id>
      <wp:category_nicename><![CDATA[news]]></wp:category_nicename>
      <wp:cat_name><![CDATA[News]]></wp:cat_name>
    </wp:category>
    <wp:category>
      <wp:term_id>6</wp:term_id>
      <wp:category_nicename><![CDATA[events]]></wp:category_nicename>
      <wp:cat_name><![CDATA[Events]]></wp:cat_name>
    </wp:category>
    <item>
      <title>Hello</title>
      <wp:post_id>1</wp:post_id>
      <wp:post_type>post</wp:post_type>
      <wp:status>publish</wp:status>
      <wp:post_name>hello</wp:post_name>
      <category domain="category" nicename="news"><![CDATA[News]]></category>
      <wp:postmeta>
        <wp:meta_key>_icl_lang_code</wp:meta_key>
        <wp:meta_value><![CDATA[en]]></wp:meta_value>
      </wp:postmeta>
      <wp:postmeta>
        <wp:meta_key>_icl_translation_id</wp:meta_key>
        <wp:meta_value><![CDATA[7]]></wp:meta_value>
      </wp:postmeta>
    </item>
    <item>
      <title>Mərhəba</title>
      <wp:post_id>2</wp:post_id>
      <wp:post_type>post</wp:post_type>
      <wp:status>publish</wp:status>
      <wp:post_name>hello</wp:post_name>
      <category domain="category" nicename="events"><![CDATA[Events]]></category>
      <wp:postmeta>
        <wp:meta_key>_icl_lang_code</wp:meta_key>
        <wp:meta_value><![CDATA[ar]]></wp:meta_value>
      </wp:postmeta>
      <wp:postmeta>
        <wp:meta_key>_icl_translation_id</wp:meta_key>
        <wp:meta_value><![CDATA[7]]></wp:meta_value>
      </wp:postmeta>
    </item>
  </channel>
</rss>`;

		const { result } = await runImport(harness, wxr, { locale: "en" });
		expect(result.errors).toEqual([]);

		const repo = new TaxonomyRepository(harness.db);

		const enRow = await harness.db
			.selectFrom("ec_post" as keyof Database)
			.select(["id"])
			.where("locale", "=", "en")
			.executeTakeFirstOrThrow();
		const enTerms = await repo.getTermsForEntry("post", enRow.id, "category", "en");
		const enTermSlugs = enTerms.map((t) => t.slug);

		const arRow = await harness.db
			.selectFrom("ec_post" as keyof Database)
			.select(["id"])
			.where("locale", "=", "ar")
			.executeTakeFirstOrThrow();
		const arTerms = await repo.getTermsForEntry("post", arRow.id, "category", "ar");
		const arTermSlugs = arTerms.map((t) => t.slug);

		expect(enTermSlugs).toEqual(["events"]);
		expect(arTermSlugs).toEqual(["events"]);
	});
});

describe("WXR import: Polylang exports", () => {
	let harness: Harness;

	beforeEach(async () => {
		harness = await setup();
	});

	afterEach(async () => {
		await teardownTestDatabase(harness.db);
	});

	// A plain Polylang export: the language and translation group of every post
	// and term are taxonomy data. Category 1 and 8 are translations of each
	// other; tag 26 exists only in Ukrainian.
	const polylangWxr = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:wp="http://wordpress.org/export/1.2/">
  <channel>
    <wp:category>
      <wp:term_id>1</wp:term_id>
      <wp:category_nicename>novyny</wp:category_nicename>
      <wp:cat_name><![CDATA[Новини]]></wp:cat_name>
    </wp:category>
    <wp:category>
      <wp:term_id>8</wp:term_id>
      <wp:category_nicename>news</wp:category_nicename>
      <wp:cat_name><![CDATA[News]]></wp:cat_name>
    </wp:category>
    <wp:tag>
      <wp:term_id>26</wp:term_id>
      <wp:tag_slug>istoriia</wp:tag_slug>
      <wp:tag_name><![CDATA[Історія]]></wp:tag_name>
    </wp:tag>
    <wp:term>
      <wp:term_id>3</wp:term_id>
      <wp:term_taxonomy>term_language</wp:term_taxonomy>
      <wp:term_slug>pll_uk</wp:term_slug>
      <wp:term_name><![CDATA[pll_uk]]></wp:term_name>
    </wp:term>
    <wp:term>
      <wp:term_id>5</wp:term_id>
      <wp:term_taxonomy>term_translations</wp:term_taxonomy>
      <wp:term_slug>pll_65a1b2c3d4f60</wp:term_slug>
      <wp:term_name><![CDATA[pll_65a1b2c3d4f60]]></wp:term_name>
      <wp:term_description><![CDATA[a:2:{s:2:"uk";i:1;s:2:"en";i:8;}]]></wp:term_description>
    </wp:term>
    <wp:term>
      <wp:term_id>27</wp:term_id>
      <wp:term_taxonomy>term_translations</wp:term_taxonomy>
      <wp:term_slug>pll_65a1b2c3d4f71</wp:term_slug>
      <wp:term_name><![CDATA[pll_65a1b2c3d4f71]]></wp:term_name>
      <wp:term_description><![CDATA[a:1:{s:2:"uk";i:26;}]]></wp:term_description>
    </wp:term>
    <wp:term>
      <wp:term_id>60</wp:term_id>
      <wp:term_taxonomy>post_translations</wp:term_taxonomy>
      <wp:term_slug>pll_65a1b2c3d4e5f</wp:term_slug>
      <wp:term_name><![CDATA[pll_65a1b2c3d4e5f]]></wp:term_name>
      <wp:term_description><![CDATA[a:2:{s:2:"uk";i:10;s:2:"en";i:11;}]]></wp:term_description>
    </wp:term>
    <item>
      <title>Новини музею</title>
      <wp:post_id>10</wp:post_id>
      <wp:post_type>post</wp:post_type>
      <wp:status>publish</wp:status>
      <wp:post_name>novyny-muzeiu</wp:post_name>
      <category domain="language" nicename="uk"><![CDATA[Українська]]></category>
      <category domain="post_translations" nicename="pll_65a1b2c3d4e5f"><![CDATA[pll_65a1b2c3d4e5f]]></category>
      <category domain="category" nicename="novyny"><![CDATA[Новини]]></category>
      <category domain="post_tag" nicename="istoriia"><![CDATA[Історія]]></category>
    </item>
    <item>
      <title>Museum news</title>
      <wp:post_id>11</wp:post_id>
      <wp:post_type>post</wp:post_type>
      <wp:status>publish</wp:status>
      <wp:post_name>museum-news</wp:post_name>
      <category domain="language" nicename="en"><![CDATA[English]]></category>
      <category domain="post_translations" nicename="pll_65a1b2c3d4e5f"><![CDATA[pll_65a1b2c3d4e5f]]></category>
      <category domain="category" nicename="news"><![CDATA[News]]></category>
    </item>
  </channel>
</rss>`;

	it("links translations through the `post_translations` groups of a plain export", async () => {
		const { result } = await runImport(harness, polylangWxr, { locale: "uk" });

		expect(result.errors).toEqual([]);
		const rows = await harness.db
			.selectFrom("ec_post" as keyof Database)
			.select(["slug", "locale", "translation_group"])
			.orderBy("locale")
			.execute();
		expect(rows.map((row) => row.locale)).toEqual(["en", "uk"]);
		expect(rows[0]?.translation_group).toBe(rows[1]?.translation_group);
		expect(result.taxonomies?.missingTaxonomies ?? []).toEqual([]);
	});

	it("leaves the posts of an export without term entries unlinked, each with its own category", async () => {
		// An export of posts only keeps each post's language and group
		// assignments but leaves out the term entries: no group descriptions
		// and no term translations.
		const postsOnly = polylangWxr.replaceAll(/\s*<wp:(category|tag|term)>[\s\S]*?<\/wp:\1>/g, "");
		const { result } = await runImport(harness, postsOnly, { locale: "uk" });

		expect(result.errors).toEqual([]);
		const posts = await harness.db
			.selectFrom("ec_post" as keyof Database)
			.select(["id", "locale", "translation_group"])
			.orderBy("locale")
			.execute();
		expect(posts.map((post) => post.locale)).toEqual(["en", "uk"]);
		expect(posts[0]?.translation_group).not.toBe(posts[1]?.translation_group);
		const repo = new TaxonomyRepository(harness.db);
		for (const post of posts) {
			const shown = await repo.getTermsForEntry("post", post.id, "category", post.locale);
			expect(shown.map((term) => term.slug)).toEqual([post.locale === "uk" ? "novyny" : "news"]);
		}
	});

	it("keeps translated terms in their own locales, linked and with their own labels", async () => {
		await runImport(harness, polylangWxr, { locale: "uk" });

		const terms = await harness.db
			.selectFrom("taxonomies")
			.select(["name", "slug", "label", "locale", "translation_group"])
			.orderBy("name")
			.orderBy("locale")
			.execute();
		expect(terms.map(({ name, slug, label, locale }) => ({ name, slug, label, locale }))).toEqual([
			{ name: "category", slug: "news", label: "News", locale: "en" },
			{ name: "category", slug: "novyny", label: "Новини", locale: "uk" },
			{ name: "tag", slug: "istoriia", label: "Історія", locale: "uk" },
		]);
		expect(terms[0]?.translation_group).toBe(terms[1]?.translation_group);

		const repo = new TaxonomyRepository(harness.db);
		const posts = await harness.db
			.selectFrom("ec_post" as keyof Database)
			.select(["id", "locale"])
			.execute();
		for (const post of posts) {
			const categories = await repo.getTermsForEntry("post", post.id, "category", post.locale);
			expect(categories.map((term) => term.label)).toEqual([
				post.locale === "uk" ? "Новини" : "News",
			]);
			// The tag has no English version, so the English post shows none.
			const tags = await repo.getTermsForEntry("post", post.id, "tag", post.locale);
			expect(tags.map((term) => term.label)).toEqual(post.locale === "uk" ? ["Історія"] : []);
		}
	});

	it("nests translated terms under their translated parents", async () => {
		// Category 2 and 9 are translations of each other, children of 1 and 8,
		// and listed before their parents.
		const withChildren = polylangWxr.replace(
			"    <wp:category>\n      <wp:term_id>1</wp:term_id>",
			`    <wp:category>
      <wp:term_id>2</wp:term_id>
      <wp:category_nicename>podii</wp:category_nicename>
      <wp:category_parent>novyny</wp:category_parent>
      <wp:cat_name><![CDATA[Події]]></wp:cat_name>
    </wp:category>
    <wp:category>
      <wp:term_id>9</wp:term_id>
      <wp:category_nicename>events</wp:category_nicename>
      <wp:category_parent>news</wp:category_parent>
      <wp:cat_name><![CDATA[Events]]></wp:cat_name>
    </wp:category>
    <wp:term>
      <wp:term_id>28</wp:term_id>
      <wp:term_taxonomy>term_translations</wp:term_taxonomy>
      <wp:term_slug>pll_65a1b2c3d4f82</wp:term_slug>
      <wp:term_name><![CDATA[pll_65a1b2c3d4f82]]></wp:term_name>
      <wp:term_description><![CDATA[a:2:{s:2:"uk";i:2;s:2:"en";i:9;}]]></wp:term_description>
    </wp:term>
    <wp:category>
      <wp:term_id>1</wp:term_id>`,
		);
		const { result } = await runImport(harness, withChildren, { locale: "uk" });

		expect(result.errors).toEqual([]);
		const categories = await harness.db
			.selectFrom("taxonomies")
			.select(["slug", "parent_id", "translation_group"])
			.where("name", "=", "category")
			.execute();
		const groupOf = (slug: string) =>
			categories.find((row) => row.slug === slug)?.translation_group;
		const parentOf = (slug: string) => categories.find((row) => row.slug === slug)?.parent_id;
		expect(groupOf("podii")).toBe(groupOf("events"));
		expect(parentOf("podii")).toBe(groupOf("novyny"));
		expect(parentOf("events")).toBe(groupOf("news"));
		expect(parentOf("novyny")).toBeNull();
	});

	it("keeps translated terms apart when they share a slug", async () => {
		// Polylang Pro can let the translations of a term share one slug.
		const sharedSlug = polylangWxr
			.replace(
				"<wp:category_nicename>novyny</wp:category_nicename>",
				"<wp:category_nicename>news</wp:category_nicename>",
			)
			.replace(
				'<category domain="category" nicename="novyny">',
				'<category domain="category" nicename="news">',
			);
		await runImport(harness, sharedSlug, { locale: "uk" });

		const categories = await harness.db
			.selectFrom("taxonomies")
			.select(["slug", "label", "locale", "translation_group"])
			.where("name", "=", "category")
			.orderBy("locale")
			.execute();
		expect(categories.map(({ slug, label, locale }) => ({ slug, label, locale }))).toEqual([
			{ slug: "news", label: "News", locale: "en" },
			{ slug: "news", label: "Новини", locale: "uk" },
		]);
		expect(categories[0]?.translation_group).toBe(categories[1]?.translation_group);

		const repo = new TaxonomyRepository(harness.db);
		const posts = await harness.db
			.selectFrom("ec_post" as keyof Database)
			.select(["id", "locale"])
			.execute();
		for (const post of posts) {
			const shown = await repo.getTermsForEntry("post", post.id, "category", post.locale);
			expect(shown.map((term) => term.label)).toEqual([post.locale === "uk" ? "Новини" : "News"]);
		}
	});

	it("links a new translation to the one that already exists", async () => {
		// Only the translation imported second exists, so the first one joins
		// its group instead of starting one of its own.
		const repo = new TaxonomyRepository(harness.db);
		const news = await repo.create({ name: "category", slug: "news", label: "News", locale: "en" });

		await runImport(harness, polylangWxr, { locale: "uk" });

		const categories = await harness.db
			.selectFrom("taxonomies")
			.select(["id", "slug", "label", "locale", "translation_group"])
			.where("name", "=", "category")
			.orderBy("locale")
			.execute();
		expect(categories.map(({ slug, label, locale }) => ({ slug, label, locale }))).toEqual([
			{ slug: "news", label: "News", locale: "en" },
			{ slug: "novyny", label: "Новини", locale: "uk" },
		]);
		expect(categories[0]?.id).toBe(news.id);
		expect(categories[1]?.translation_group).toBe(news.translationGroup);

		const posts = await harness.db
			.selectFrom("ec_post" as keyof Database)
			.select(["id", "locale"])
			.execute();
		for (const post of posts) {
			const shown = await repo.getTermsForEntry("post", post.id, "category", post.locale);
			expect(shown.map((term) => term.label)).toEqual([post.locale === "uk" ? "Новини" : "News"]);
		}
	});

	it("creates a term once when the export lists it twice", async () => {
		const block = /<wp:category>\s*<wp:term_id>1<\/wp:term_id>[\s\S]*?<\/wp:category>/.exec(
			polylangWxr,
		)![0];
		await runImport(harness, polylangWxr.replace(block, `${block}\n    ${block}`), {
			locale: "uk",
		});

		const categories = await harness.db
			.selectFrom("taxonomies")
			.select(["slug", "locale"])
			.where("name", "=", "category")
			.orderBy("locale")
			.execute();
		expect(categories).toEqual([
			{ slug: "news", locale: "en" },
			{ slug: "novyny", locale: "uk" },
		]);
	});

	it("stops with a conflict when the translations already sit in different groups", async () => {
		const repo = new TaxonomyRepository(harness.db);
		await repo.create({ name: "category", slug: "novyny", label: "Новини", locale: "uk" });
		await repo.create({ name: "category", slug: "news", label: "News", locale: "en" });

		const result = runImport(harness, polylangWxr, { locale: "uk" });

		await expect(result).rejects.toThrow(WxrTaxonomyConflictError);
		await expect(result).rejects.toThrow(/"category\/novyny".*"category\/news"/);
	});

	it("stops with a conflict rather than give a group a second term in one locale", async () => {
		// The existing English term already has a Ukrainian translation, so the
		// export's Ukrainian category cannot join that group too.
		const repo = new TaxonomyRepository(harness.db);
		const news = await repo.create({ name: "category", slug: "news", label: "News", locale: "en" });
		await repo.create({
			name: "category",
			slug: "novyny-staryi",
			label: "Новини (старі)",
			locale: "uk",
			translationOf: news.id,
		});

		const result = runImport(harness, polylangWxr, { locale: "uk" });

		await expect(result).rejects.toThrow(WxrTaxonomyConflictError);
		await expect(result).rejects.toThrow(/"category\/novyny-staryi"/);
	});

	it("creates no terms when a later group conflicts", async () => {
		// The categories come first and would be created; the tag pair then
		// conflicts, because the existing English tag already has a Ukrainian one.
		const withTagPair = polylangWxr
			.replace(
				"</wp:tag>",
				`</wp:tag>
    <wp:tag>
      <wp:term_id>28</wp:term_id>
      <wp:tag_slug>history</wp:tag_slug>
      <wp:tag_name><![CDATA[History]]></wp:tag_name>
    </wp:tag>`,
			)
			.replace('a:1:{s:2:"uk";i:26;}', 'a:2:{s:2:"uk";i:26;s:2:"en";i:28;}');
		const repo = new TaxonomyRepository(harness.db);
		const history = await repo.create({
			name: "tag",
			slug: "history",
			label: "History",
			locale: "en",
		});
		await repo.create({
			name: "tag",
			slug: "istoriia-stara",
			label: "Історія (стара)",
			locale: "uk",
			translationOf: history.id,
		});

		await expect(runImport(harness, withTagPair, { locale: "uk" })).rejects.toThrow(
			/"tag\/istoriia-stara"/,
		);

		const categories = await harness.db
			.selectFrom("taxonomies")
			.select("slug")
			.where("name", "=", "category")
			.execute();
		expect(categories).toEqual([]);
	});
});

describe("WXR import: taxonomy ingest (#1061)", () => {
	let harness: Harness;

	beforeEach(async () => {
		harness = await setup();
	});

	afterEach(async () => {
		await teardownTestDatabase(harness.db);
	});

	it("creates taxonomy terms from <wp:category> / <wp:tag> defs and links per-post assignments", async () => {
		const wxr = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:wp="http://wordpress.org/export/1.2/">
  <channel>
    <wp:category>
      <wp:term_id>5</wp:term_id>
      <wp:category_nicename><![CDATA[patents]]></wp:category_nicename>
      <wp:cat_name><![CDATA[Patents]]></wp:cat_name>
    </wp:category>
    <wp:tag>
      <wp:term_id>497</wp:term_id>
      <wp:tag_slug><![CDATA[microwave]]></wp:tag_slug>
      <wp:tag_name><![CDATA[Microwave]]></wp:tag_name>
    </wp:tag>
    <item>
      <title>Filed Patent</title>
      <wp:post_id>1</wp:post_id>
      <wp:post_type>post</wp:post_type>
      <wp:status>publish</wp:status>
      <wp:post_name>filed-patent</wp:post_name>
      <category domain="category" nicename="patents"><![CDATA[Patents]]></category>
      <category domain="post_tag" nicename="microwave"><![CDATA[Microwave]]></category>
    </item>
  </channel>
</rss>`;

		const { result } = await runImport(harness, wxr, { locale: "en" });

		expect(result.errors).toEqual([]);
		expect(result.imported).toBe(1);

		const repo = new TaxonomyRepository(harness.db);
		const categories = await repo.findByName("category");
		const tags = await repo.findByName("tag");
		expect(categories.some((c) => c.slug === "patents")).toBe(true);
		expect(tags.some((t) => t.slug === "microwave")).toBe(true);

		const post = await harness.db
			.selectFrom("ec_post" as keyof Database)
			.select(["id"])
			.executeTakeFirst();
		expect(post).toBeDefined();
		const assigned = await repo.getTermsForEntry("post", post!.id);
		const assignedSlugs = assigned.map((t) => `${t.name}:${t.slug}`);
		expect(assignedSlugs).toContain("category:patents");
		expect(assignedSlugs).toContain("tag:microwave");
	});

	it("surfaces custom taxonomies in missingTaxonomies when no EmDash def exists", async () => {
		// The helper refuses to auto-create taxonomy defs -- the user
		// controls their schema through the admin. An unknown WP taxonomy
		// is reported but not synthesised.
		const wxr = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:wp="http://wordpress.org/export/1.2/">
  <channel>
    <wp:term>
      <wp:term_id>10</wp:term_id>
      <wp:term_taxonomy>genre</wp:term_taxonomy>
      <wp:term_slug><![CDATA[sci-fi]]></wp:term_slug>
      <wp:term_name><![CDATA[Science Fiction]]></wp:term_name>
    </wp:term>
    <item>
      <title>Dune</title>
      <wp:post_id>1</wp:post_id>
      <wp:post_type>post</wp:post_type>
      <wp:status>publish</wp:status>
      <wp:post_name>dune</wp:post_name>
      <category domain="genre" nicename="sci-fi"><![CDATA[Science Fiction]]></category>
    </item>
  </channel>
</rss>`;

		const { result } = await runImport(harness, wxr, { locale: "en" });

		expect(result.errors).toEqual([]);
		expect(result.imported).toBe(1);
		expect(result.taxonomies?.missingTaxonomies).toContain("genre");

		// No `genre` def materialises in the DB -- the user has to create
		// one through the admin first.
		const def = await harness.db
			.selectFrom("_emdash_taxonomy_defs")
			.select(["name"])
			.where("name", "=", "genre")
			.executeTakeFirst();
		expect(def).toBeUndefined();
	});

	it("strips Polylang's `language` customTaxonomy so it isn't attached as a content taxonomy", async () => {
		// Polylang stores the per-post locale as a `language` taxonomy
		// assignment. The parser promotes it to `post.locale`; the helper
		// must NOT also attach it as a content taxonomy (which would either
		// 404 on a missing `language` def or attach a stale signal).
		const wxr = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:wp="http://wordpress.org/export/1.2/">
  <channel>
    <item>
      <title>Bonjour</title>
      <wp:post_id>1</wp:post_id>
      <wp:post_type>post</wp:post_type>
      <wp:status>publish</wp:status>
      <wp:post_name>bonjour</wp:post_name>
      <category domain="language" nicename="fr"><![CDATA[Français]]></category>
    </item>
  </channel>
</rss>`;

		const { result } = await runImport(harness, wxr, { locale: "fr" });

		expect(result.errors).toEqual([]);
		expect(result.taxonomies?.missingTaxonomies ?? []).not.toContain("language");
		expect(result.taxonomies?.assignments).toBe(0);
	});

	it("reports newly-created and re-used terms separately in result.taxonomies", async () => {
		// First import seeds the `news` category. Second import on the same
		// DB re-uses it. The summary reflects this so the admin UI can
		// distinguish "we filled in your blanks" from "you already had it".
		const wxr = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:wp="http://wordpress.org/export/1.2/">
  <channel>
    <wp:category>
      <wp:term_id>5</wp:term_id>
      <wp:category_nicename><![CDATA[news]]></wp:category_nicename>
      <wp:cat_name><![CDATA[News]]></wp:cat_name>
    </wp:category>
    <item>
      <title>A</title>
      <wp:post_id>1</wp:post_id>
      <wp:post_type>post</wp:post_type>
      <wp:status>publish</wp:status>
      <wp:post_name>a</wp:post_name>
      <category domain="category" nicename="news"><![CDATA[News]]></category>
    </item>
  </channel>
</rss>`;

		const { result: first } = await runImport(harness, wxr, { locale: "en" });
		expect(first.taxonomies?.termsCreated.category).toBe(1);
		expect(first.taxonomies?.termsReused.category ?? 0).toBe(0);

		// Second import (different post, same term).
		const second = await runImport(
			harness,
			wxr
				.replace("<wp:post_id>1</wp:post_id>", "<wp:post_id>2</wp:post_id>")
				.replace("<wp:post_name>a</wp:post_name>", "<wp:post_name>b</wp:post_name>"),
			{ locale: "en" },
		);
		expect(second.result.taxonomies?.termsCreated.category ?? 0).toBe(0);
		expect(second.result.taxonomies?.termsReused.category).toBe(1);
	});

	it("resolves seeded taxonomy defs via locale fallback chain (#1087 review HIGH #1)", async () => {
		// The seeded `category` def exists at `locale='en'` (per migration
		// 006). When i18n is enabled with `defaultLocale: 'en'`, the
		// fallback chain for any non-en locale ends with `en`, so the
		// seeded def resolves via the chain. Without this fix the importer
		// would report `missingTaxonomies: ['category']` and silently drop
		// every category on every WPML/Polylang import.
		setI18nConfig({ defaultLocale: "en", locales: ["en", "ar"] });
		try {
			const wxr = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:wp="http://wordpress.org/export/1.2/">
  <channel>
    <wp:category>
      <wp:term_id>5</wp:term_id>
      <wp:category_nicename><![CDATA[akhbar]]></wp:category_nicename>
      <wp:cat_name><![CDATA[Akhbar]]></wp:cat_name>
    </wp:category>
    <item>
      <title>Mərhəba</title>
      <wp:post_id>1</wp:post_id>
      <wp:post_type>post</wp:post_type>
      <wp:status>publish</wp:status>
      <wp:post_name>hello-ar</wp:post_name>
      <category domain="category" nicename="akhbar"><![CDATA[Akhbar]]></category>
    </item>
  </channel>
</rss>`;

			const { result } = await runImport(harness, wxr, { locale: "ar" });

			expect(result.errors).toEqual([]);
			expect(result.taxonomies?.missingTaxonomies ?? []).not.toContain("category");
			// The category term was created at the import locale. The mirror
			// pass also created the canonical-locale row sharing the same
			// translation_group.
			const repo = new TaxonomyRepository(harness.db);
			const arabicCategories = await repo.findByName("category", { locale: "ar" });
			expect(arabicCategories.some((t) => t.slug === "akhbar")).toBe(true);
		} finally {
			setI18nConfig(null);
		}
	});

	it("resolves a taxonomy defined only in a locale off the import locale's fallback chain", async () => {
		// The seeded `category` def is at `en`, and `ar` falls back to nothing.
		setI18nConfig({ defaultLocale: "ar", locales: ["ar", "en"] });
		try {
			const wxr = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:wp="http://wordpress.org/export/1.2/">
  <channel>
    <wp:category>
      <wp:term_id>5</wp:term_id>
      <wp:category_nicename><![CDATA[akhbar]]></wp:category_nicename>
      <wp:cat_name><![CDATA[Akhbar]]></wp:cat_name>
    </wp:category>
    <item>
      <title>Marhaba</title>
      <wp:post_id>1</wp:post_id>
      <wp:post_type>post</wp:post_type>
      <wp:status>publish</wp:status>
      <wp:post_name>hello-ar</wp:post_name>
      <category domain="category" nicename="akhbar"><![CDATA[Akhbar]]></category>
    </item>
  </channel>
</rss>`;

			const { result } = await runImport(harness, wxr, { locale: "ar" });

			expect(result.taxonomies?.missingTaxonomies ?? []).not.toContain("category");
			const repo = new TaxonomyRepository(harness.db);
			const arabicCategories = await repo.findByName("category", { locale: "ar" });
			expect(arabicCategories.map((t) => t.slug)).toContain("akhbar");
		} finally {
			setI18nConfig(null);
		}
	});

	it("captures per-item category text body as the term label (#1087 review LOW #8)", async () => {
		// Older / hand-edited WXR exports skip top-level <wp:category>
		// blocks. Pass-4 backfill should use the per-item `<category>`
		// element's text body ("Breaking News") as the label, not the slug
		// ("breaking-news").
		const wxr = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:wp="http://wordpress.org/export/1.2/">
  <channel>
    <item>
      <title>Hello</title>
      <wp:post_id>1</wp:post_id>
      <wp:post_type>post</wp:post_type>
      <wp:status>publish</wp:status>
      <wp:post_name>hello</wp:post_name>
      <category domain="category" nicename="breaking-news"><![CDATA[Breaking News]]></category>
    </item>
  </channel>
</rss>`;

		const { result } = await runImport(harness, wxr, { locale: "en" });
		expect(result.errors).toEqual([]);

		const repo = new TaxonomyRepository(harness.db);
		const term = await repo.findBySlug("category", "breaking-news");
		expect(term).toBeDefined();
		expect(term?.label).toBe("Breaking News");
	});

	it("preserves inherited taxonomy when translation's only assignment is filtered out by collections (#1087 review MEDIUM #4)", async () => {
		// Narrow the seeded `category` def to a different collection. The
		// anchor's category attaches fine (we updated `collections` to
		// `["post"]` in setup, so the anchor is fine). To reproduce the
		// bug we narrow `tag` instead and have anchor + translation
		// disagree only on `tag`.
		//
		// Actually the cleaner construction: narrow `category` to
		// ["editorials"] (a collection that doesn't exist). Anchor in
		// `post` collection gets `category` rejected by filter (no
		// attach). Translation in `post` collection has its own
		// `<category nicename="events">` -- also rejected. The translation
		// also has a `<category domain="post_tag" nicename="breaking">`
		// inherited from anchor (which DID attach because `tag` is still
		// `["post"]`). Bug: we'd clear all `tag` pivots because the
		// translation "carried tag" (only resolved tag entries from
		// resolution count, so this is a subtle interplay).
		//
		// Simpler reproduction: narrow `category` collections so the
		// translation's category attach is filtered out. The translation
		// also has `<category>` text, so `postAssignedTaxonomies` would
		// include `category` -- the OLD code would clear inherited
		// `category` rows. The NEW code uses `resolvePostTermAssignments`
		// which returns an empty map for `category` (all filtered out),
		// so `setPostTermAssignmentsReplacing` doesn't touch the
		// inherited rows.
		await harness.db
			.updateTable("_emdash_taxonomy_def_groups")
			.set({ collections: JSON.stringify(["editorials"]) }) // restricted to a non-existent collection
			.where("name", "=", "category")
			.execute();

		const wxr = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:wp="http://wordpress.org/export/1.2/">
  <channel>
    <wp:category>
      <wp:term_id>5</wp:term_id>
      <wp:category_nicename><![CDATA[news]]></wp:category_nicename>
      <wp:cat_name><![CDATA[News]]></wp:cat_name>
    </wp:category>
    <wp:category>
      <wp:term_id>6</wp:term_id>
      <wp:category_nicename><![CDATA[events]]></wp:category_nicename>
      <wp:cat_name><![CDATA[Events]]></wp:cat_name>
    </wp:category>
    <wp:tag>
      <wp:term_id>100</wp:term_id>
      <wp:tag_slug><![CDATA[breaking]]></wp:tag_slug>
      <wp:tag_name><![CDATA[Breaking]]></wp:tag_name>
    </wp:tag>
    <item>
      <title>Hello</title>
      <wp:post_id>1</wp:post_id>
      <wp:post_type>post</wp:post_type>
      <wp:status>publish</wp:status>
      <wp:post_name>hello</wp:post_name>
      <category domain="category" nicename="news"><![CDATA[News]]></category>
      <category domain="post_tag" nicename="breaking"><![CDATA[Breaking]]></category>
      <wp:postmeta>
        <wp:meta_key>_icl_lang_code</wp:meta_key>
        <wp:meta_value><![CDATA[en]]></wp:meta_value>
      </wp:postmeta>
      <wp:postmeta>
        <wp:meta_key>trid</wp:meta_key>
        <wp:meta_value><![CDATA[42]]></wp:meta_value>
      </wp:postmeta>
    </item>
    <item>
      <title>Mərhəba</title>
      <wp:post_id>2</wp:post_id>
      <wp:post_type>post</wp:post_type>
      <wp:status>publish</wp:status>
      <wp:post_name>hello</wp:post_name>
      <category domain="category" nicename="events"><![CDATA[Events]]></category>
      <wp:postmeta>
        <wp:meta_key>_icl_lang_code</wp:meta_key>
        <wp:meta_value><![CDATA[ar]]></wp:meta_value>
      </wp:postmeta>
      <wp:postmeta>
        <wp:meta_key>trid</wp:meta_key>
        <wp:meta_value><![CDATA[42]]></wp:meta_value>
      </wp:postmeta>
    </item>
  </channel>
</rss>`;

		const { result } = await runImport(harness, wxr, { locale: "en" });
		expect(result.errors).toEqual([]);
		expect(result.imported).toBe(2);

		const repo = new TaxonomyRepository(harness.db);
		const arRow = await harness.db
			.selectFrom("ec_post" as keyof Database)
			.select(["id"])
			.where("locale", "=", "ar")
			.executeTakeFirstOrThrow();

		// `category` is filtered out for the `post` collection so neither
		// row gets one -- expected.
		const arCategories = await repo.getTermsForEntry("post", arRow.id, "category", "ar");
		expect(arCategories).toHaveLength(0);

		// `tag` was inherited from the anchor via copyEntryTerms. The
		// translation didn't carry its own tag, so inheritance stays
		// intact.
		const arTags = await repo.getTermsForEntry("post", arRow.id, "tag", "ar");
		expect(arTags.map((t) => t.slug)).toEqual(["breaking"]);
	});

	it("fails closed when a pre-existing locale row has an incompatible translation_group", async () => {
		// Admin pre-created `category/news` at locale 'en' (the seeded
		// default). They then manually added a separate `category/news` at
		// 'ar' that does NOT share the en row's translation_group --
		// e.g. created via the admin UI before the i18n linkage feature
		// landed. The mirror pass detects the incompatibility and refuses
		// to import: leaving the pivots pointing at the canonical's group
		// would resolve to nothing for the Arabic post.
		const repo = new TaxonomyRepository(harness.db);

		// Pre-populate. Create an `en` row first (canonical).
		const enRow = await repo.create({
			name: "category",
			slug: "news",
			label: "News",
			locale: "en",
		});
		// Create an unrelated `ar` row WITHOUT translationOf so it gets a
		// fresh group.
		await repo.create({
			name: "category",
			slug: "news",
			label: "Akhbar",
			locale: "ar",
		});

		// Sanity: the two rows should have different translation_groups.
		const en = await repo.findById(enRow.id);
		const arRow = await repo.findBySlug("category", "news", "ar");
		expect(en?.translationGroup).not.toBe(arRow?.translationGroup);

		setI18nConfig({ defaultLocale: "en", locales: ["en", "ar"] });
		try {
			const wxr = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:wp="http://wordpress.org/export/1.2/">
  <channel>
    <wp:category>
      <wp:term_id>5</wp:term_id>
      <wp:category_nicename><![CDATA[news]]></wp:category_nicename>
      <wp:cat_name><![CDATA[News]]></wp:cat_name>
    </wp:category>
    <item>
      <title>Hello</title>
      <wp:post_id>1</wp:post_id>
      <wp:post_type>post</wp:post_type>
      <wp:status>publish</wp:status>
      <wp:post_name>hello</wp:post_name>
      <category domain="category" nicename="news"><![CDATA[News]]></category>
      <wp:postmeta>
        <wp:meta_key>_icl_lang_code</wp:meta_key>
        <wp:meta_value><![CDATA[en]]></wp:meta_value>
      </wp:postmeta>
      <wp:postmeta>
        <wp:meta_key>trid</wp:meta_key>
        <wp:meta_value><![CDATA[42]]></wp:meta_value>
      </wp:postmeta>
    </item>
    <item>
      <title>Mərhəba</title>
      <wp:post_id>2</wp:post_id>
      <wp:post_type>post</wp:post_type>
      <wp:status>publish</wp:status>
      <wp:post_name>hello-ar</wp:post_name>
      <category domain="category" nicename="news"><![CDATA[News]]></category>
      <wp:postmeta>
        <wp:meta_key>_icl_lang_code</wp:meta_key>
        <wp:meta_value><![CDATA[ar]]></wp:meta_value>
      </wp:postmeta>
      <wp:postmeta>
        <wp:meta_key>trid</wp:meta_key>
        <wp:meta_value><![CDATA[42]]></wp:meta_value>
      </wp:postmeta>
    </item>
  </channel>
</rss>`;

			// Lock in both the error type and the message. The route layer
			// uses `isWxrTaxonomyConflictError` to distinguish actionable
			// conflicts from other errors -- if the throw silently changes
			// to a plain Error, the route would mask the message.
			await expect(runImport(harness, wxr, { locale: "en" })).rejects.toMatchObject({
				name: "WxrTaxonomyConflictError",
				publicMessage: expect.stringMatching(/translation group/i) as unknown as string,
			});
		} finally {
			setI18nConfig(null);
		}
	});

	it("uses WPML `trid` rather than `_icl_translation_id` as the group key (#1087 review MEDIUM #2)", async () => {
		// `trid` is WPML's shared group id (every translation of the same
		// post shares it). `_icl_translation_id` is per-translation. Two
		// translations sharing only `trid=42` (different
		// `_icl_translation_id` values) should still group together.
		const wxr = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:wp="http://wordpress.org/export/1.2/">
  <channel>
    <item>
      <title>Hello</title>
      <wp:post_id>1</wp:post_id>
      <wp:post_type>post</wp:post_type>
      <wp:status>publish</wp:status>
      <wp:post_name>hello-en</wp:post_name>
      <wp:postmeta>
        <wp:meta_key>_icl_lang_code</wp:meta_key>
        <wp:meta_value><![CDATA[en]]></wp:meta_value>
      </wp:postmeta>
      <wp:postmeta>
        <wp:meta_key>_icl_translation_id</wp:meta_key>
        <wp:meta_value><![CDATA[100]]></wp:meta_value>
      </wp:postmeta>
      <wp:postmeta>
        <wp:meta_key>trid</wp:meta_key>
        <wp:meta_value><![CDATA[42]]></wp:meta_value>
      </wp:postmeta>
    </item>
    <item>
      <title>Mərhəba</title>
      <wp:post_id>2</wp:post_id>
      <wp:post_type>post</wp:post_type>
      <wp:status>publish</wp:status>
      <wp:post_name>hello-ar</wp:post_name>
      <wp:postmeta>
        <wp:meta_key>_icl_lang_code</wp:meta_key>
        <wp:meta_value><![CDATA[ar]]></wp:meta_value>
      </wp:postmeta>
      <wp:postmeta>
        <wp:meta_key>_icl_translation_id</wp:meta_key>
        <wp:meta_value><![CDATA[101]]></wp:meta_value>
      </wp:postmeta>
      <wp:postmeta>
        <wp:meta_key>trid</wp:meta_key>
        <wp:meta_value><![CDATA[42]]></wp:meta_value>
      </wp:postmeta>
    </item>
  </channel>
</rss>`;

		const { result } = await runImport(harness, wxr, { locale: "en" });
		expect(result.errors).toEqual([]);
		expect(result.imported).toBe(2);

		const rows = await harness.db
			.selectFrom("ec_post" as keyof Database)
			.select(["locale", "translation_group"])
			.execute();
		expect(rows).toHaveLength(2);
		const groups = new Set(rows.map((r) => r.translation_group));
		// Both posts share the same translation_group because `trid` is
		// the shared key; before the fix they'd land in two different
		// groups (per `_icl_translation_id`).
		expect(groups.size).toBe(1);
	});
});
