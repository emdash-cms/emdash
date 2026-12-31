import type {
	Kysely,
	KyselyPlugin,
	PluginTransformQueryArgs,
	PluginTransformResultArgs,
	QueryResult,
	RootOperationNode,
	UnknownRow,
} from "kysely";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { ContentRepository } from "../../../src/database/repositories/content.js";
import type { Database } from "../../../src/database/types.js";
import { getMenuWithDb } from "../../../src/menus/index.js";
import { SchemaRegistry } from "../../../src/schema/registry.js";
import { applySeed } from "../../../src/seed/apply.js";
import type { SeedFile } from "../../../src/seed/types.js";
import { setupTestDatabase, teardownTestDatabase } from "../../utils/test-db.js";

class QueryCountingPlugin implements KyselyPlugin {
	count = 0;

	transformQuery(args: PluginTransformQueryArgs): RootOperationNode {
		this.count += 1;
		return args.node;
	}

	transformResult(args: PluginTransformResultArgs): Promise<QueryResult<UnknownRow>> {
		return Promise.resolve(args.result);
	}
}

const SEED: SeedFile = {
	version: "1",
	content: {
		pages: [
			{ id: "about-page", slug: "about", status: "published", data: { title: "About" } },
			{
				id: "about-page-fr",
				slug: "a-propos",
				locale: "fr",
				translationOf: "about-page",
				status: "published",
				data: { title: "À propos" },
			},
		],
	},
	menus: [
		{
			name: "main",
			label: "Main",
			items: [{ type: "page", label: "About", ref: "about-page-fr", collection: "pages" }],
		},
	],
};

describe("seeded menu items that reference a translated entry", () => {
	let db: Kysely<Database>;

	beforeEach(async () => {
		db = await setupTestDatabase();
		const registry = new SchemaRegistry(db);
		await registry.createCollection({ slug: "pages", label: "Pages", urlPattern: "/{slug}" });
		await registry.createField("pages", { slug: "title", label: "Title", type: "string" });
		await applySeed(db, SEED, { includeContent: true });
	});

	afterEach(async () => {
		await teardownTestDatabase(db);
	});

	async function resolveMenu() {
		const counter = new QueryCountingPlugin();
		const menu = await getMenuWithDb("main", db.withPlugin(counter));
		return { urls: menu?.items.map((item) => item.url), queries: counter.count };
	}

	it("resolve to the menu locale's variant through the translation group, as menu items saved in the admin do", async () => {
		const seeded = await resolveMenu();

		// A menu item that names the translation by its own ID needs the extra lookup by ID.
		const fr = await new ContentRepository(db).findBySlug("pages", "a-propos", "fr");
		await db.updateTable("_emdash_menu_items").set({ reference_id: fr!.id }).execute();
		const byEntryId = await resolveMenu();

		expect(seeded.urls).toEqual(["/about"]);
		expect(byEntryId.urls).toEqual(["/a-propos"]);
		expect(seeded.queries).toBe(byEntryId.queries - 1);
	});
});
