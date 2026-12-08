/**
 * Taxonomy reads through each transport: the Cloudflare `PluginBridge` RPC
 * entrypoint and the workerd HTTP bridge, against a migrated database.
 */

import type { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("cloudflare:workers", () => ({
	WorkerEntrypoint: class {
		ctx: unknown;
		env: unknown;
		constructor(ctx: unknown, env: unknown) {
			this.ctx = ctx;
			this.env = env;
		}
	},
	// eslint-disable-next-line typescript/no-extraneous-class -- Cloudflare RPC base class stub
	RpcTarget: class {},
}));

import { ContentRepository } from "../../../../core/src/database/repositories/content.js";
import type { Database } from "../../../../core/src/database/types.js";
import {
	setupTestDatabaseWithCollections,
	teardownTestDatabase,
} from "../../../../core/tests/utils/test-db.js";
import { createBridgeHandler } from "../../../../workerd/src/sandbox/bridge-handler.js";
import { PluginBridge } from "../../../src/sandbox/bridge.js";
import { createD1Shim, kyselyExecutor } from "../../utils/d1-shim.js";

interface TaxonomyReads {
	list(options?: { locale?: string }): Promise<unknown>;
	terms(taxonomy: string, options?: { locale?: string }): Promise<unknown>;
	entryTerms(
		collection: string,
		entryId: string,
		options?: { taxonomy?: string; locale?: string },
	): Promise<unknown>;
}

type Transport = (db: Kysely<Database>) => TaxonomyReads;

const viaPluginBridge: Transport = (db) => {
	const bridge = new PluginBridge(
		{
			props: {
				pluginId: "taxonomy-plugin",
				pluginVersion: "1.0.0",
				capabilities: ["taxonomies:read"],
				allowedHosts: [],
				storageCollections: [],
			},
		} as never,
		{ DB: createD1Shim(kyselyExecutor(db)) } as never,
	);
	return {
		list: (options) => bridge.taxonomyList(options),
		terms: (taxonomy, options) => bridge.taxonomyTerms(taxonomy, options),
		entryTerms: (collection, entryId, options) =>
			bridge.taxonomyEntryTerms(collection, entryId, options),
	};
};

const viaWorkerd: Transport = (db) => {
	const handler = createBridgeHandler({
		pluginId: "taxonomy-plugin",
		version: "1.0.0",
		capabilities: ["taxonomies:read"],
		allowedHosts: [],
		storageCollections: [],
		db,
		emailSend: () => null,
	});
	async function call(op: string, body: Record<string, unknown>): Promise<unknown> {
		const response = await handler(
			new Request(`http://bridge/${op}`, { method: "POST", body: JSON.stringify(body) }),
		);
		const reply = (await response.json()) as { result?: unknown; error?: unknown };
		if (reply.error !== undefined) throw new Error(JSON.stringify(reply.error));
		return reply.result;
	}
	return {
		list: (options) => call("taxonomy/list", { ...options }),
		terms: (taxonomy, options) => call("taxonomy/terms", { taxonomy, ...options }),
		entryTerms: (collection, entryId, options) =>
			call("taxonomy/entryTerms", { collection, entryId, ...options }),
	};
};

interface TermRow {
	id: string;
	name: string;
	slug: string;
	label: string;
	data?: string | null;
	locale?: string;
	translation_group?: string;
	sort_order?: number;
}

let db: Kysely<Database>;

async function insertTerms(rows: TermRow[]): Promise<void> {
	await db
		.insertInto("taxonomies")
		.values(
			rows.map((row) => ({
				parent_id: null,
				data: null,
				locale: "en",
				translation_group: row.id,
				sort_order: 0,
				...row,
			})),
		)
		.execute();
}

async function createEntry(): Promise<string> {
	const entry = await new ContentRepository(db).create({
		type: "post",
		slug: "entry",
		data: { title: "Entry" },
	});
	return entry.translationGroup ?? entry.id;
}

/** A French translation, whose translation group differs from its ID. */
async function createTranslation(): Promise<{ id: string; translationGroup: string }> {
	const repo = new ContentRepository(db);
	const source = await repo.create({ type: "post", slug: "entry", data: { title: "Entry" } });
	const translation = await repo.create({
		type: "post",
		slug: "entree",
		data: { title: "Entrée" },
		locale: "fr",
		translationOf: source.id,
	});
	if (!translation.translationGroup || translation.translationGroup === translation.id) {
		throw new Error("The translation did not join the source's translation group");
	}
	return { id: translation.id, translationGroup: translation.translationGroup };
}

async function attach(entryGroup: string, termGroup: string): Promise<void> {
	await db
		.insertInto("content_taxonomies")
		.values({ collection: "post", entry_id: entryGroup, taxonomy_id: termGroup })
		.execute();
}

beforeEach(async () => {
	db = await setupTestDatabaseWithCollections();
	await db.deleteFrom("taxonomies").execute();
});

afterEach(async () => {
	await teardownTestDatabase(db);
});

describe.each([
	{ transport: "PluginBridge", open: viaPluginBridge },
	{ transport: "workerd bridge", open: viaWorkerd },
])("taxonomy reads through $transport", ({ open }) => {
	describe("taxonomy/list", () => {
		it("maps rows: int→bool, JSON collections, nullable label_singular", async () => {
			for (const table of ["_emdash_taxonomy_defs", "_emdash_taxonomy_def_groups"] as const) {
				await db
					.updateTable(table)
					.set({ hierarchical: 1, collections: '["posts","pages"]' })
					.where("name", "=", "category")
					.execute();
				await db
					.updateTable(table)
					.set({ hierarchical: 0, collections: "not-json" })
					.where("name", "=", "tag")
					.execute();
			}
			await db
				.updateTable("_emdash_taxonomy_defs")
				.set({ label: "Categories", label_singular: "Category" })
				.where("name", "=", "category")
				.execute();
			await db
				.updateTable("_emdash_taxonomy_defs")
				.set({ label: "Tags", label_singular: null })
				.where("name", "=", "tag")
				.execute();

			expect(await open(db).list()).toEqual([
				{
					name: "category",
					label: "Categories",
					labelSingular: "Category",
					hierarchical: true,
					collections: ["posts", "pages"],
					locale: "en",
				},
				{
					name: "tag",
					label: "Tags",
					labelSingular: null,
					hierarchical: false,
					collections: [],
					locale: "en",
				},
			]);
		});

		it("filters by locale only when provided", async () => {
			const category = await db
				.selectFrom("_emdash_taxonomy_defs")
				.selectAll()
				.where("name", "=", "category")
				.executeTakeFirstOrThrow();
			await db
				.insertInto("_emdash_taxonomy_defs")
				.values({
					...category,
					id: "category-de",
					label: "Kategorien",
					label_singular: "Kategorie",
					hierarchical: 1,
					collections: '["posts"]',
					locale: "de",
				})
				.execute();
			const reads = open(db);

			const all = (await reads.list()) as Array<{ name: string; locale: string }>;
			expect(all.map(({ name, locale }) => `${name}:${locale}`).toSorted()).toEqual([
				"category:de",
				"category:en",
				"tag:en",
			]);
			expect(await reads.list({ locale: "de" })).toEqual([
				{
					name: "category",
					label: "Kategorien",
					labelSingular: "Kategorie",
					hierarchical: true,
					collections: ["posts"],
					locale: "de",
				},
			]);
		});
	});

	describe("taxonomy/terms", () => {
		it("maps rows including JSON data and translation group", async () => {
			await insertTerms([
				{
					id: "term-1",
					name: "category",
					slug: "news",
					label: "News",
					data: '{"color":"red"}',
					translation_group: "tg-1",
				},
			]);
			expect(await open(db).terms("category")).toEqual([
				{
					id: "term-1",
					taxonomy: "category",
					slug: "news",
					label: "News",
					parentId: null,
					data: { color: "red" },
					locale: "en",
					translationGroup: "tg-1",
				},
			]);
		});

		it("returns null data for malformed JSON", async () => {
			await insertTerms([
				{ id: "term-1", name: "category", slug: "news", label: "News", data: "{broken" },
			]);
			const terms = (await open(db).terms("category")) as Array<{ data: unknown }>;
			expect(terms[0]?.data).toBeNull();
		});

		it("filters by the taxonomy name and by locale when provided", async () => {
			await insertTerms([
				{ id: "news-en", name: "category", slug: "news", label: "News", translation_group: "g" },
				{
					id: "news-fr",
					name: "category",
					slug: "actualites",
					label: "Actualités",
					locale: "fr",
					translation_group: "g",
				},
				{ id: "tag-en", name: "tag", slug: "featured", label: "Featured" },
			]);
			const reads = open(db);

			const all = (await reads.terms("category")) as Array<{ id: string }>;
			expect(all.map(({ id }) => id).toSorted()).toEqual(["news-en", "news-fr"]);
			const french = (await reads.terms("category", { locale: "fr" })) as Array<{ id: string }>;
			expect(french.map(({ id }) => id)).toEqual(["news-fr"]);
		});

		it("orders by the manual position ahead of the label, then by ID", async () => {
			await insertTerms([
				{ id: "a", name: "category", slug: "a", label: "A", sort_order: 2 },
				{ id: "z", name: "category", slug: "z", label: "Z", sort_order: 1 },
				{ id: "m", name: "category", slug: "m", label: "M", sort_order: 1 },
				{ id: "n2", name: "category", slug: "n2", label: "N", sort_order: 1 },
				{ id: "n1", name: "category", slug: "n1", label: "N", sort_order: 1 },
			]);
			const terms = (await open(db).terms("category")) as Array<{ id: string }>;
			expect(terms.map(({ id }) => id)).toEqual(["m", "n1", "n2", "z", "a"]);
		});
	});

	describe("taxonomy/entryTerms", () => {
		it("joins the pivot on the entry's and the term's translation groups", async () => {
			await insertTerms([
				{ id: "term-1", name: "category", slug: "news", label: "News", translation_group: "tg-1" },
			]);
			const entry = await createTranslation();
			await attach(entry.translationGroup, "tg-1");

			expect(await open(db).entryTerms("post", entry.translationGroup)).toEqual([
				{
					id: "term-1",
					taxonomy: "category",
					slug: "news",
					label: "News",
					parentId: null,
					data: null,
					locale: "en",
					translationGroup: "tg-1",
				},
			]);
		});

		it("applies the taxonomy and locale filters when provided", async () => {
			await insertTerms([
				{ id: "news-en", name: "category", slug: "news", label: "News", translation_group: "c" },
				{
					id: "news-de",
					name: "category",
					slug: "nachrichten",
					label: "Nachrichten",
					locale: "de",
					translation_group: "c",
				},
				{ id: "tag-en", name: "tag", slug: "featured", label: "Featured", translation_group: "t" },
				{
					id: "tag-de",
					name: "tag",
					slug: "empfohlen",
					label: "Empfohlen",
					locale: "de",
					translation_group: "t",
				},
			]);
			const entryGroup = await createEntry();
			await attach(entryGroup, "c");
			await attach(entryGroup, "t");

			const terms = (await open(db).entryTerms("post", entryGroup, {
				taxonomy: "tag",
				locale: "de",
			})) as Array<{ id: string }>;
			expect(terms.map(({ id }) => id)).toEqual(["tag-de"]);
		});
	});
});
