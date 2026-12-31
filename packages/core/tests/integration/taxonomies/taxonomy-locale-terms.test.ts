/**
 * Locale-aware term resolution for content entries (issue #1218).
 *
 * `content_taxonomies` stores translation groups for both content and terms.
 * Resolving the terms for an entry must still scope to the entry's own locale,
 * otherwise every locale variant of the term is returned.
 *
 * The bug was that the admin content-editor terms route
 * (`/content/:collection/:id/terms/:taxonomy`) never passed a locale, so a
 * French post showed both the English and French variants of its tag.
 */

import { Role, type RoleLevel } from "@emdash-cms/auth";
import type { APIContext } from "astro";
import type { Kysely } from "kysely";
import { ulid } from "ulidx";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { handleContentGet } from "../../../src/api/handlers/content.js";
import {
	handleTaxonomyCreate,
	handleTaxonomyList,
	handleTermCreate,
	handleTermDelete,
	handleTermGet,
	handleTermList,
	handleTermUpdate,
	type TermWithCount,
} from "../../../src/api/handlers/taxonomies.js";
import {
	GET as getTerms,
	POST as postTerms,
} from "../../../src/astro/routes/api/content/[collection]/[id]/terms/[taxonomy].js";
import { up as up045 } from "../../../src/database/migrations/045_taxonomy_parent_group.js";
import { ContentRepository } from "../../../src/database/repositories/content.js";
import { TaxonomyRepository } from "../../../src/database/repositories/taxonomy.js";
import type { Database } from "../../../src/database/types.js";
import { setI18nConfig } from "../../../src/i18n/config.js";
import {
	describeEachDialect,
	setupForDialectWithCollections,
	teardownForDialect,
	type DialectTestContext,
} from "../../utils/test-db.js";

interface TermFixture {
	enContentId: string;
	frContentId: string;
	frContentSlug: string;
	enTagId: string;
	frTagId: string;
}

async function seedLocalizedTags(db: Kysely<Database>): Promise<TermFixture> {
	const contentRepo = new ContentRepository(db);
	const taxRepo = new TaxonomyRepository(db);

	// Two content rows: EN + FR, same translation group.
	const enContent = await contentRepo.create({
		type: "post",
		slug: "hello",
		data: { title: "Hello" },
		locale: "en",
	});
	const frContent = await contentRepo.create({
		type: "post",
		slug: "bonjour",
		data: { title: "Bonjour" },
		locale: "fr",
		translationOf: enContent.id,
	});

	// One tag with an EN + FR translation (shared translation_group).
	const enTag = await taxRepo.create({
		name: "tags",
		slug: "news",
		label: "News",
		locale: "en",
	});
	const frTag = await taxRepo.create({
		name: "tags",
		slug: "actualites",
		label: "Actualités",
		locale: "fr",
		translationOf: enTag.id,
	});

	// One group assignment covers both content translations.
	await taxRepo.attachToEntry("post", enContent.id, enTag.id);

	return {
		enContentId: enContent.id,
		frContentId: frContent.id,
		frContentSlug: frContent.slug,
		enTagId: enTag.id,
		frTagId: frTag.id,
	};
}

const adminUser = {
	id: "u-admin",
	email: "a@example.com",
	name: "Admin",
	role: Role.ADMIN as RoleLevel,
};

const subscriberUser = {
	id: "u-subscriber",
	email: "s@example.com",
	name: "Subscriber",
	role: Role.SUBSCRIBER as RoleLevel,
};

function buildGetContext(
	db: Kysely<Database>,
	params: { collection: string; id: string; taxonomy: string },
	user: { id: string; role: RoleLevel } = adminUser,
): APIContext {
	const url = new URL(
		`http://localhost/_emdash/api/content/${params.collection}/${params.id}/terms/${params.taxonomy}`,
	);
	return {
		params,
		url,
		request: new Request(url, { headers: { "X-EmDash-Request": "1" } }),
		locals: {
			emdash: {
				db,
				handleContentGet: (collection: string, id: string, locale?: string) =>
					handleContentGet(db, collection, id, locale),
			},
			user,
		},
		// eslint-disable-next-line typescript/no-unsafe-type-assertion -- minimal stub for tests
	} as unknown as APIContext;
}

function buildPostContext(
	db: Kysely<Database>,
	params: { collection: string; id: string; taxonomy: string },
	termIds: string[],
): APIContext {
	const url = new URL(
		`http://localhost/_emdash/api/content/${params.collection}/${params.id}/terms/${params.taxonomy}`,
	);
	return {
		params,
		url,
		request: new Request(url, {
			method: "POST",
			headers: { "Content-Type": "application/json", "X-EmDash-Request": "1" },
			body: JSON.stringify({ termIds }),
		}),
		locals: {
			emdash: {
				db,
				handleContentGetForWrite: (collection: string, id: string, locale?: string) =>
					handleContentGet(db, collection, id, locale, undefined, { refuseAmbiguousSlug: true }),
			},
			user: adminUser,
		},
		// eslint-disable-next-line typescript/no-unsafe-type-assertion -- minimal stub for tests
	} as unknown as APIContext;
}

interface TermsResponse {
	data?: {
		terms?: Array<{ id: string; slug: string; label: string; locale: string }>;
		unresolved?: Array<{
			translationGroup: string;
			availableLocales: string[];
			translations: Array<{ id: string; slug: string; locale: string }>;
		}>;
		entryLocale?: string;
		defaultLocale?: string;
		implicitDefaultLocale?: boolean;
	};
	error?: { code: string };
}

describeEachDialect("content terms route locale-awareness (#1218)", (dialect) => {
	let ctx: DialectTestContext;

	beforeEach(async () => {
		ctx = await setupForDialectWithCollections(dialect);
	});

	afterEach(async () => {
		setI18nConfig(null);
		await teardownForDialect(ctx);
	});

	it("persists the configured default instead of the database column default", async () => {
		setI18nConfig({ defaultLocale: "ja", locales: ["ja"] });

		const definition = await handleTaxonomyCreate(ctx.db, {
			name: "categories",
			label: "Categories",
		});
		expect(definition.success).toBe(true);
		if (!definition.success) throw new Error(definition.error.message);
		expect(definition.data.taxonomy.locale).toBe("ja");

		const term = await unwrap(
			handleTermCreate(ctx.db, "categories", {
				slug: "news",
				label: "News",
			}),
		);
		expect(term.locale).toBe("ja");

		const controlId = ulid();
		await ctx.db
			.insertInto("taxonomies")
			.values({
				id: controlId,
				name: "categories",
				slug: "database-default",
				label: "Database default",
				parent_id: null,
				data: null,
				translation_group: controlId,
			})
			.execute();
		const control = await ctx.db
			.selectFrom("taxonomies")
			.select("locale")
			.where("id", "=", controlId)
			.executeTakeFirstOrThrow();
		expect(control.locale).toBe("en");
	});

	it("uses the implicit English locale when i18n is not configured", async () => {
		setI18nConfig(null);

		const definition = await handleTaxonomyCreate(ctx.db, {
			name: "categories",
			label: "Categories",
		});
		expect(definition.success).toBe(true);
		if (!definition.success) throw new Error(definition.error.message);
		expect(definition.data.taxonomy.locale).toBe("en");

		const term = await unwrap(
			handleTermCreate(ctx.db, "categories", {
				slug: "news",
				label: "News",
			}),
		);
		expect(term.locale).toBe("en");
	});

	it("stores term locales with the configured casing", async () => {
		setI18nConfig({ defaultLocale: "en", locales: ["en", "zh-TW"] });
		await insertHierarchicalDef(ctx.db, "categories");
		const term = await unwrap(
			handleTermCreate(ctx.db, "categories", {
				slug: "news",
				label: "News",
				locale: "zh-tw",
			}),
		);

		expect(term.locale).toBe("zh-TW");
	});

	it("rejects a parent when creating a term in a flat taxonomy", async () => {
		setI18nConfig({ defaultLocale: "en", locales: ["en", "fr"] });
		const source = await handleTaxonomyCreate(ctx.db, {
			name: "tags",
			label: "Tags",
			hierarchical: false,
		});
		if (!source.success) throw new Error(source.error.message);
		const translated = await handleTaxonomyCreate(ctx.db, {
			name: "tags",
			label: "Étiquettes",
			locale: "fr",
			translationOf: source.data.taxonomy.id,
		});
		if (!translated.success) throw new Error(translated.error.message);
		const parent = await unwrap(
			handleTermCreate(ctx.db, "tags", { slug: "actualites", label: "Actualités", locale: "fr" }),
		);

		const result = await handleTermCreate(ctx.db, "tags", {
			slug: "locales",
			label: "Locales",
			locale: "fr",
			parentId: parent.id,
		});

		expect(result).toEqual({
			success: false,
			error: {
				code: "VALIDATION_ERROR",
				message: "Taxonomy 'tags' is not hierarchical and cannot have parent terms",
			},
		});
	});

	it("rejects a new parent when updating a term in a flat taxonomy", async () => {
		setI18nConfig({ defaultLocale: "en", locales: ["en", "fr"] });
		const source = await handleTaxonomyCreate(ctx.db, {
			name: "tags",
			label: "Tags",
			hierarchical: false,
		});
		if (!source.success) throw new Error(source.error.message);
		const translated = await handleTaxonomyCreate(ctx.db, {
			name: "tags",
			label: "Étiquettes",
			locale: "fr",
			translationOf: source.data.taxonomy.id,
		});
		if (!translated.success) throw new Error(translated.error.message);
		const parent = await unwrap(
			handleTermCreate(ctx.db, "tags", { slug: "actualites", label: "Actualités", locale: "fr" }),
		);
		await unwrap(
			handleTermCreate(ctx.db, "tags", { slug: "locales", label: "Locales", locale: "fr" }),
		);

		const result = await handleTermUpdate(
			ctx.db,
			"tags",
			"locales",
			{ parentId: parent.id },
			{ locale: "fr" },
		);

		expect(result).toEqual({
			success: false,
			error: {
				code: "VALIDATION_ERROR",
				message: "Taxonomy 'tags' is not hierarchical and cannot have parent terms",
			},
		});
		const unchanged = await unwrap(handleTermGet(ctx.db, "tags", "locales", { locale: "fr" }));
		expect(unchanged.parentId).toBeNull();
	});

	it("resolves taxonomy reads with the configured locale casing", async () => {
		setI18nConfig({ defaultLocale: "en", locales: ["en", "zh-TW"] });
		const createdDef = await handleTaxonomyCreate(ctx.db, {
			name: "categories",
			label: "Categories",
			locale: "zh-tw",
		});
		expect(createdDef.success).toBe(true);

		const definitions = await handleTaxonomyList(ctx.db, { locale: "zh-tw" });
		expect(definitions.success).toBe(true);
		if (!definitions.success) throw new Error(definitions.error.message);
		expect(definitions.data.taxonomies.map((taxonomy) => taxonomy.name)).toEqual(["categories"]);

		await unwrap(
			handleTermCreate(ctx.db, "categories", {
				slug: "news",
				label: "News",
				locale: "zh-tw",
			}),
		);

		const listed = await handleTermList(ctx.db, "categories", { locale: "zh-tw" });
		expect(listed.success).toBe(true);
		if (!listed.success) throw new Error(listed.error.message);
		expect(listed.data.terms.map((term) => term.slug)).toEqual(["news"]);

		const fetched = await handleTermGet(ctx.db, "categories", "news", { locale: "zh-tw" });
		expect(fetched.success).toBe(true);

		const updated = await handleTermUpdate(
			ctx.db,
			"categories",
			"news",
			{ label: "Latest news" },
			{ locale: "zh-tw" },
		);
		expect(updated.success).toBe(true);

		const deleted = await handleTermDelete(ctx.db, "categories", "news", {
			locale: "zh-tw",
		});
		expect(deleted.success).toBe(true);
	});

	it("repository resolves only the entry-locale variant when locale is given", async () => {
		const fx = await seedLocalizedTags(ctx.db);
		const taxRepo = new TaxonomyRepository(ctx.db);

		const all = await taxRepo.getTermsForEntry("post", fx.frContentId, "tags");
		expect(all).toHaveLength(2); // bug surface: both locales without a filter

		const frOnly = await taxRepo.getTermsForEntry("post", fx.frContentId, "tags", "fr");
		expect(frOnly).toHaveLength(1);
		expect(frOnly[0]!.id).toBe(fx.frTagId);
	});

	it("updates description only when provided, and clears it on empty string", async () => {
		setI18nConfig({ defaultLocale: "en", locales: ["en"] });
		await unwrap(
			handleTaxonomyCreate(ctx.db, {
				name: "tags",
				label: "Tags",
				hierarchical: false,
			}),
		);
		const created = await unwrap(
			handleTermCreate(ctx.db, "tags", {
				slug: "news",
				label: "News",
				description: "Original description",
			}),
		);
		expect(created.description).toBe("Original description");

		// Omitting description preserves the stored value.
		const labelOnly = await unwrap(
			handleTermUpdate(ctx.db, "tags", "news", { label: "Latest news" }),
		);
		expect(labelOnly.description).toBe("Original description");

		// Empty string clears it.
		const cleared = await unwrap(handleTermUpdate(ctx.db, "tags", "news", { description: "" }));
		expect(cleared.description).toBe("");

		const fetched = await unwrap(handleTermGet(ctx.db, "tags", "news"));
		expect(fetched.description).toBe("");
	});

	it.each(["case-studies", "Posts"])(
		"GET returns COLLECTION_NOT_FOUND for invalid collection name: %s",
		async (collection) => {
			const res = await getTerms(
				buildGetContext(ctx.db, { collection, id: "entry-id", taxonomy: "tags" }),
			);
			expect(res.status).toBe(404);
			const body = (await res.json()) as TermsResponse;
			expect(body.error?.code).toBe("COLLECTION_NOT_FOUND");
		},
	);

	it("GET returns only the FR variant for the FR entry", async () => {
		const fx = await seedLocalizedTags(ctx.db);

		const res = await getTerms(
			buildGetContext(ctx.db, { collection: "post", id: fx.frContentId, taxonomy: "tags" }),
		);
		expect(res.status).toBe(200);
		const body = (await res.json()) as TermsResponse;
		expect(body.error).toBeUndefined();
		const ids = (body.data?.terms ?? []).map((t) => t.id);
		expect(ids).toEqual([fx.frTagId]);
	});

	it("GET returns only the EN variant for the EN entry", async () => {
		const fx = await seedLocalizedTags(ctx.db);

		const res = await getTerms(
			buildGetContext(ctx.db, { collection: "post", id: fx.enContentId, taxonomy: "tags" }),
		);
		expect(res.status).toBe(200);
		const body = (await res.json()) as TermsResponse;
		const ids = (body.data?.terms ?? []).map((t) => t.id);
		expect(ids).toEqual([fx.enTagId]);
	});

	it("GET by slug returns only the FR variant for the FR entry", async () => {
		const fx = await seedLocalizedTags(ctx.db);

		const res = await getTerms(
			buildGetContext(ctx.db, { collection: "post", id: fx.frContentSlug, taxonomy: "tags" }),
		);
		expect(res.status).toBe(200);
		const body = (await res.json()) as TermsResponse;
		expect(body.error).toBeUndefined();
		const ids = (body.data?.terms ?? []).map((t) => t.id);
		expect(ids).toEqual([fx.frTagId]);
	});

	it("POST response echoes only the entry-locale variant", async () => {
		const fx = await seedLocalizedTags(ctx.db);

		// Re-set the FR entry's tags via the EN term id (resolved to the group).
		const res = await postTerms(
			buildPostContext(ctx.db, { collection: "post", id: fx.frContentId, taxonomy: "tags" }, [
				fx.enTagId,
			]),
		);
		expect(res.status).toBe(200);
		const body = (await res.json()) as TermsResponse;
		expect(body.error).toBeUndefined();
		const ids = (body.data?.terms ?? []).map((t) => t.id);
		expect(ids).toEqual([fx.frTagId]);
	});

	it("POST refreshes published translations and taxonomy facets", async () => {
		const fx = await seedLocalizedTags(ctx.db);
		const content = new ContentRepository(ctx.db);
		await content.publish("post", fx.enContentId);
		await content.publish("post", fx.frContentId);
		const invalidate = vi.fn().mockResolvedValue(undefined);
		const context = buildPostContext(
			ctx.db,
			{ collection: "post", id: fx.frContentSlug, taxonomy: "tags" },
			[],
		);
		Object.assign(context, { cache: { enabled: true, invalidate } });

		const response = await postTerms(context);
		expect(response.status).toBe(200);
		expect(
			await new TaxonomyRepository(ctx.db).getTermsForEntry("post", fx.frContentId, "tags", "fr"),
		).toEqual([]);
		expect(invalidate).toHaveBeenCalledOnce();
		expect(invalidate).toHaveBeenCalledWith({
			tags: expect.arrayContaining([
				"post",
				fx.enContentId,
				fx.frContentId,
				"emdash:taxonomy:tags",
			]),
		});
	});

	it("batches cache purges for large translation groups", async () => {
		const fx = await seedLocalizedTags(ctx.db);
		const content = new ContentRepository(ctx.db);
		const additionalIds: string[] = [];
		for (let index = 0; index < 97; index++) {
			const entry = await content.create({
				type: "post",
				slug: `extra-${index}`,
				locale: `en-${String(index + 1).padStart(3, "0")}`,
				translationOf: fx.enContentId,
				data: { title: `Translation ${index}` },
			});
			additionalIds.push(entry.id);
		}
		const invalidate = vi.fn(async ({ tags }: { tags: string[] }) => {
			if (tags.length > 100) throw new Error("Too many purge tags");
		});
		const context = buildPostContext(
			ctx.db,
			{ collection: "post", id: fx.frContentId, taxonomy: "tags" },
			[],
		);
		Object.assign(context, { cache: { enabled: true, invalidate } });

		const response = await postTerms(context);
		expect(response.status).toBe(200);
		expect(invalidate).toHaveBeenCalledTimes(2);
		const purgedTags = invalidate.mock.calls.flatMap(([{ tags }]) => tags);
		expect(new Set(purgedTags)).toEqual(
			new Set(["post", fx.enContentId, fx.frContentId, ...additionalIds, "emdash:taxonomy:tags"]),
		);
	});

	it("falls back to the configured default-locale term and exposes its actual locale", async () => {
		setI18nConfig({ defaultLocale: "en", locales: ["en", "fr"] });
		const content = new ContentRepository(ctx.db);
		const taxonomies = new TaxonomyRepository(ctx.db);
		const entry = await content.create({
			type: "post",
			slug: "bonjour",
			data: { title: "Bonjour" },
			locale: "fr",
		});
		const tag = await taxonomies.create({
			name: "tags",
			slug: "news",
			label: "News",
			locale: "en",
		});
		await taxonomies.attachToEntry("post", entry.id, tag.id);

		const res = await getTerms(
			buildGetContext(ctx.db, { collection: "post", id: entry.id, taxonomy: "tags" }),
		);
		const body = (await res.json()) as TermsResponse;

		expect(body.data).toMatchObject({
			entryLocale: "fr",
			defaultLocale: "en",
			implicitDefaultLocale: false,
			unresolved: [],
		});
		expect(body.data?.terms).toEqual([
			expect.objectContaining({ id: tag.id, slug: "news", locale: "en" }),
		]);
	});

	it("keeps an assignment unresolved when neither exact nor default locale exists", async () => {
		setI18nConfig({ defaultLocale: "en", locales: ["en", "fr", "de", "ja"] });
		const content = new ContentRepository(ctx.db);
		const taxonomies = new TaxonomyRepository(ctx.db);
		const entry = await content.create({
			type: "post",
			slug: "bonjour",
			data: { title: "Bonjour" },
			locale: "fr",
		});
		const jaTag = await taxonomies.create({
			name: "tags",
			slug: "nyusu",
			label: "ニュース",
			locale: "ja",
		});
		const deTag = await taxonomies.create({
			name: "tags",
			slug: "nachrichten",
			label: "Nachrichten",
			locale: "de",
			translationOf: jaTag.id,
		});
		await taxonomies.attachToEntry("post", entry.id, jaTag.id);

		const res = await getTerms(
			buildGetContext(ctx.db, { collection: "post", id: entry.id, taxonomy: "tags" }),
		);
		const body = (await res.json()) as TermsResponse;

		expect(body.data?.terms).toEqual([]);
		expect(body.data?.unresolved).toEqual([
			{
				translationGroup: jaTag.translationGroup,
				availableLocales: ["de", "ja"],
				translations: [
					{ id: deTag.id, slug: "nachrichten", locale: "de" },
					{ id: jaTag.id, slug: "nyusu", locale: "ja" },
				],
			},
		]);
	});

	it("keeps a newly assigned unresolved group visible on every content sibling", async () => {
		setI18nConfig({ defaultLocale: "en", locales: ["en", "fr", "ja"] });
		const content = new ContentRepository(ctx.db);
		const taxonomies = new TaxonomyRepository(ctx.db);
		const enEntry = await content.create({
			type: "post",
			slug: "hello",
			data: { title: "Hello" },
			locale: "en",
		});
		const frEntry = await content.create({
			type: "post",
			slug: "bonjour",
			data: { title: "Bonjour" },
			locale: "fr",
			translationOf: enEntry.id,
		});
		const jaTag = await taxonomies.create({
			name: "tags",
			slug: "nyusu",
			label: "ニュース",
			locale: "ja",
		});

		const post = await postTerms(
			buildPostContext(ctx.db, { collection: "post", id: frEntry.id, taxonomy: "tags" }, [
				jaTag.id,
			]),
		);
		const postBody = (await post.json()) as TermsResponse;
		expect(postBody.data?.terms).toEqual([]);
		expect(postBody.data?.unresolved?.[0]?.availableLocales).toEqual(["ja"]);

		for (const entryId of [enEntry.id, frEntry.id]) {
			const res = await getTerms(
				buildGetContext(ctx.db, { collection: "post", id: entryId, taxonomy: "tags" }),
			);
			const body = (await res.json()) as TermsResponse;
			expect(body.data?.unresolved?.[0]?.translationGroup).toBe(jaTag.translationGroup);
		}
	});

	it("reports the implicit English default for existing mixed-locale data", async () => {
		const content = new ContentRepository(ctx.db);
		const taxonomies = new TaxonomyRepository(ctx.db);
		const entry = await content.create({
			type: "post",
			slug: "hello",
			data: { title: "Hello" },
			locale: "en",
		});
		const jaTag = await taxonomies.create({
			name: "tags",
			slug: "nyusu",
			label: "ニュース",
			locale: "ja",
		});
		await taxonomies.attachToEntry("post", entry.id, jaTag.id);

		const res = await getTerms(
			buildGetContext(ctx.db, { collection: "post", id: entry.id, taxonomy: "tags" }),
		);
		const body = (await res.json()) as TermsResponse;

		expect(body.data).toMatchObject({
			entryLocale: "en",
			defaultLocale: "en",
			implicitDefaultLocale: true,
			terms: [],
		});
		expect(body.data?.unresolved?.[0]?.availableLocales).toEqual(["ja"]);
	});

	it("lists exact variants first and default-locale variants for untranslated groups", async () => {
		setI18nConfig({ defaultLocale: "en", locales: ["en", "fr"] });
		await insertHierarchicalDef(ctx.db, "categories");
		const taxonomies = new TaxonomyRepository(ctx.db);
		const enOnly = await taxonomies.create({
			name: "categories",
			slug: "news",
			label: "News",
			locale: "en",
		});
		const enSports = await taxonomies.create({
			name: "categories",
			slug: "sports",
			label: "Sports",
			locale: "en",
		});
		const frSports = await taxonomies.create({
			name: "categories",
			slug: "sports-fr",
			label: "Sports FR",
			locale: "fr",
			translationOf: enSports.id,
		});

		const listed = await handleTermList(ctx.db, "categories", {
			locale: "fr",
			resolveFallback: true,
			includeCounts: false,
		});
		expect(listed.success).toBe(true);
		if (!listed.success) throw new Error(listed.error.message);
		expect(listed.data.terms).toEqual([
			expect.objectContaining({ id: enOnly.id, locale: "en" }),
			expect.objectContaining({ id: frSports.id, locale: "fr" }),
		]);
	});

	it("rejects fallback-resolved term lists without a requested locale", async () => {
		const listed = await handleTermList(ctx.db, "tag", {
			resolveFallback: true,
			includeCounts: false,
		});

		expect(listed).toEqual({
			success: false,
			error: {
				code: "VALIDATION_ERROR",
				message: "A locale is required when resolving taxonomy fallbacks",
			},
		});
	});
});

/**
 * Parent links are stored as the parent's translation_group, not a locale-bound
 * row id, so a child stays nested under the parent in every locale (#1347).
 */
async function insertHierarchicalDef(db: Kysely<Database>, name: string): Promise<void> {
	await db
		.insertInto("_emdash_taxonomy_defs")
		.values({
			id: ulid(),
			name,
			label: name,
			label_singular: null,
			hierarchical: 1,
			collections: JSON.stringify([]),
			locale: "en",
			translation_group: ulid(),
		})
		.execute();
}

function findInTree(terms: TermWithCount[], slug: string): TermWithCount | undefined {
	for (const term of terms) {
		if (term.slug === slug) return term;
		const nested = findInTree(term.children, slug);
		if (nested) return nested;
	}
	return undefined;
}

describeEachDialect("content terms route without draft access", (dialect) => {
	let ctx: DialectTestContext;

	beforeEach(async () => {
		ctx = await setupForDialectWithCollections(dialect);
	});

	afterEach(async () => {
		setI18nConfig(null);
		await teardownForDialect(ctx);
	});

	it("GET answers 404 to a Subscriber until the entry is published", async () => {
		const fx = await seedLocalizedTags(ctx.db);
		const params = { collection: "post", id: fx.enContentId, taxonomy: "tags" };

		const draft = await getTerms(buildGetContext(ctx.db, params, subscriberUser));
		expect(draft.status, await draft.clone().text()).toBe(404);

		await new ContentRepository(ctx.db).update("post", fx.enContentId, { status: "published" });
		const published = await getTerms(buildGetContext(ctx.db, params, subscriberUser));
		expect(published.status).toBe(200);
		const body = (await published.json()) as TermsResponse;
		expect((body.data?.terms ?? []).map((t) => t.id)).toEqual([fx.enTagId]);
	});

	it("GET hides terms assigned for an unpublished translation from a Subscriber", async () => {
		setI18nConfig({ defaultLocale: "en", locales: ["en", "fr"] });
		const fx = await seedLocalizedTags(ctx.db);
		await new ContentRepository(ctx.db).update("post", fx.enContentId, { status: "published" });
		// A term typed into the draft French translation exists in French only.
		const frOnlyTag = await new TaxonomyRepository(ctx.db).create({
			name: "tags",
			slug: "rachat",
			label: "Rachat",
			locale: "fr",
		});
		await postTerms(
			buildPostContext(ctx.db, { collection: "post", id: fx.frContentId, taxonomy: "tags" }, [
				fx.frTagId,
				frOnlyTag.id,
			]),
		);
		const params = { collection: "post", id: fx.enContentId, taxonomy: "tags" };

		const forEditor = await getTerms(buildGetContext(ctx.db, params));
		const editorBody = (await forEditor.json()) as TermsResponse;
		expect(editorBody.data?.unresolved?.map((a) => a.translationGroup)).toEqual([
			frOnlyTag.translationGroup,
		]);

		const forSubscriber = await getTerms(buildGetContext(ctx.db, params, subscriberUser));
		expect(forSubscriber.status).toBe(200);
		const subscriberBody = (await forSubscriber.json()) as TermsResponse;
		expect((subscriberBody.data?.terms ?? []).map((t) => t.id)).toEqual([fx.enTagId]);
		expect(subscriberBody.data?.unresolved).toEqual([]);
	});
});

describeEachDialect("taxonomy parent stays nested across locales (#1347)", (dialect) => {
	let ctx: DialectTestContext;

	beforeEach(async () => {
		ctx = await setupForDialectWithCollections(dialect);
		await insertHierarchicalDef(ctx.db, "categories");
	});

	afterEach(async () => {
		await teardownForDialect(ctx);
	});

	it("nests a child under a parent translated AFTER the child", async () => {
		// Child is translated before the parent: the FR parent does not exist
		// when the FR child is created.
		const enParent = await unwrap(
			handleTermCreate(ctx.db, "categories", { slug: "news", label: "News", locale: "en" }),
		);
		const enChild = await unwrap(
			handleTermCreate(ctx.db, "categories", {
				slug: "breaking",
				label: "Breaking",
				locale: "en",
				parentId: enParent.id,
			}),
		);
		await unwrap(
			handleTermCreate(ctx.db, "categories", {
				slug: "actualites",
				label: "Actualités",
				locale: "fr",
				parentId: enParent.id,
				translationOf: enChild.id,
			}),
		);

		// Now translate the parent into FR.
		await unwrap(
			handleTermCreate(ctx.db, "categories", {
				slug: "actus",
				label: "Actus",
				locale: "fr",
				translationOf: enParent.id,
			}),
		);

		const frList = await handleTermList(ctx.db, "categories", { locale: "fr" });
		if (!frList.success) throw new Error(frList.error.message);
		// The FR child must be nested under the FR parent, not flattened to root.
		expect(frList.data.terms.map((t) => t.slug)).toEqual(["actus"]);
		const frParent = frList.data.terms[0]!;
		expect(frParent.children.map((c) => c.slug)).toEqual(["actualites"]);

		// EN tree is unaffected.
		const enList = await handleTermList(ctx.db, "categories", { locale: "en" });
		if (!enList.success) throw new Error(enList.error.message);
		expect(enList.data.terms.map((t) => t.slug)).toEqual(["news"]);
		expect(enList.data.terms[0]!.children.map((c) => c.slug)).toEqual(["breaking"]);
	});

	it("keeps each locale's child under its own parent in an unfiltered list", async () => {
		const enParent = await unwrap(
			handleTermCreate(ctx.db, "categories", { slug: "news", label: "News", locale: "en" }),
		);
		const enChild = await unwrap(
			handleTermCreate(ctx.db, "categories", {
				slug: "breaking",
				label: "Breaking",
				locale: "en",
				parentId: enParent.id,
			}),
		);
		const frParent = await unwrap(
			handleTermCreate(ctx.db, "categories", {
				slug: "actus",
				label: "Actus",
				locale: "fr",
				translationOf: enParent.id,
			}),
		);
		await unwrap(
			handleTermCreate(ctx.db, "categories", {
				slug: "actualites",
				label: "Actualités",
				locale: "fr",
				parentId: frParent.id,
				translationOf: enChild.id,
			}),
		);

		// No locale filter: rows from both locales are returned. Each child must
		// stay under the parent in its own locale, not collapse onto a shared
		// translation_group key.
		const list = await handleTermList(ctx.db, "categories");
		if (!list.success) throw new Error(list.error.message);
		const roots = list.data.terms.toSorted((a, b) => a.slug.localeCompare(b.slug));
		expect(roots.map((t) => t.slug)).toEqual(["actus", "news"]);
		const actus = roots[0]!;
		const news = roots[1]!;
		expect(actus.children.map((c) => c.slug)).toEqual(["actualites"]);
		expect(news.children.map((c) => c.slug)).toEqual(["breaking"]);
	});

	it("rejects a translation parented to its own translation group", async () => {
		const enTerm = await unwrap(
			handleTermCreate(ctx.db, "categories", { slug: "news", label: "News", locale: "en" }),
		);
		// Creating an FR translation of enTerm whose parent is enTerm (same group)
		// is a cross-locale self-parent and must be rejected, not silently stored.
		const res = await handleTermCreate(ctx.db, "categories", {
			slug: "actus",
			label: "Actus",
			locale: "fr",
			parentId: enTerm.id,
			translationOf: enTerm.id,
		});
		expect(res.success).toBe(false);
		if (res.success) throw new Error("expected validation failure");
		expect(res.error.code).toBe("VALIDATION_ERROR");
	});

	it("rejects a parent that belongs to a different taxonomy", async () => {
		await insertHierarchicalDef(ctx.db, "tags");
		const otherParent = await unwrap(
			handleTermCreate(ctx.db, "tags", { slug: "misc", label: "Misc", locale: "en" }),
		);
		const res = await handleTermCreate(ctx.db, "categories", {
			slug: "orphan",
			label: "Orphan",
			locale: "en",
			parentId: otherParent.id,
		});
		expect(res.success).toBe(false);
		if (res.success) throw new Error("expected validation failure");
		expect(res.error.code).toBe("VALIDATION_ERROR");
	});

	it("backfills legacy locale-bound parent_id to the translation_group", async () => {
		// Simulate pre-#1347 rows by writing locale-bound parent ids directly.
		const enParentId = ulid();
		const group = enParentId; // anchor row: translation_group == id
		const frParentId = ulid();
		const enChildId = ulid();
		const childGroup = enChildId;
		const frChildId = ulid();

		await ctx.db
			.insertInto("taxonomies")
			.values([
				{
					id: enParentId,
					name: "categories",
					slug: "news",
					label: "News",
					parent_id: null,
					data: null,
					locale: "en",
					translation_group: group,
				},
				{
					id: frParentId,
					name: "categories",
					slug: "actus",
					label: "Actus",
					parent_id: null,
					data: null,
					locale: "fr",
					translation_group: group,
				},
				{
					id: enChildId,
					name: "categories",
					slug: "breaking",
					label: "Breaking",
					parent_id: enParentId, // legacy: anchor row id (== group)
					data: null,
					locale: "en",
					translation_group: childGroup,
				},
				{
					id: frChildId,
					name: "categories",
					slug: "actualites",
					label: "Actualités",
					parent_id: frParentId, // legacy: cross-locale row id (the bug)
					data: null,
					locale: "fr",
					translation_group: childGroup,
				},
			])
			.execute();

		await up045(ctx.db);

		const repo = new TaxonomyRepository(ctx.db);
		const frChild = await repo.findById(frChildId);
		const enChild = await repo.findById(enChildId);
		// Both children now reference the parent's translation_group.
		expect(frChild!.parentId).toBe(group);
		expect(enChild!.parentId).toBe(group);

		// And the FR tree renders nested rather than flattened.
		const frList = await handleTermList(ctx.db, "categories", { locale: "fr" });
		if (!frList.success) throw new Error(frList.error.message);
		const frParent = findInTree(frList.data.terms, "actus");
		expect(frParent?.children.map((c) => c.slug)).toEqual(["actualites"]);
	});

	it("leaves a group where only one row has a parent split across locales", async () => {
		// The shape `handleTermUpdate` produces: a reparent applied to one row.
		// 045 rewrites parent_id values, so it converges rows that all point at
		// some parent; a row still holding NULL is outside its WHERE clause.
		const parentId = ulid();
		const enChildId = ulid();
		const frChildId = ulid();
		const childGroup = enChildId;

		await ctx.db
			.insertInto("taxonomies")
			.values([
				{
					id: parentId,
					name: "categories",
					slug: "news",
					label: "News",
					parent_id: null,
					data: null,
					locale: "en",
					translation_group: parentId,
				},
				{
					id: enChildId,
					name: "categories",
					slug: "breaking",
					label: "Breaking",
					parent_id: parentId,
					data: null,
					locale: "en",
					translation_group: childGroup,
				},
				{
					id: frChildId,
					name: "categories",
					slug: "actualites",
					label: "Actualités",
					parent_id: null, // never reparented — the update named the EN row
					data: null,
					locale: "fr",
					translation_group: childGroup,
				},
			])
			.execute();

		await up045(ctx.db);

		const repo = new TaxonomyRepository(ctx.db);
		const rows = await repo.findTranslations(childGroup);
		// 045 cannot converge this: the group still holds two parents.
		expect(new Set(rows.map((row) => row.parentId))).toEqual(new Set([parentId, null]));

		// So the term is a child in EN and a root in FR.
		const frList = await handleTermList(ctx.db, "categories", { locale: "fr" });
		if (!frList.success) throw new Error(frList.error.message);
		expect(frList.data.terms.map((term) => term.slug)).toEqual(["actualites"]);
	});
});

async function unwrap<T>(
	p: Promise<
		| { success: true; data: { term: T } }
		| { success: false; error: { code: string; message: string } }
	>,
): Promise<T> {
	const res = await p;
	if (!res.success) throw new Error(`${res.error.code}: ${res.error.message}`);
	return res.data.term;
}
