import type { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
	handleContentCreate,
	handleContentGet,
	handleContentPublish,
} from "../../src/api/index.js";
import { ContentRepository } from "../../src/database/repositories/content.js";
import type { Database } from "../../src/database/types.js";
import { emdashLoader } from "../../src/loader.js";
import { runWithContext } from "../../src/request-context.js";
import { setupTestDatabaseWithCollections, teardownTestDatabase } from "../utils/test-db.js";

vi.mock("virtual:emdash/config", () => ({
	default: { i18n: { defaultLocale: "de", locales: ["de", "en"], prefixDefaultLocale: false } },
}));

describe("loader entry IDs with a request-scoped database", () => {
	let db: Kysely<Database>;

	beforeEach(async () => {
		db = await setupTestDatabaseWithCollections();
		for (const [locale, slug] of [
			["de", "mein-beitrag"],
			["en", "my-post"],
		] as const) {
			const result = await handleContentCreate(db, "post", {
				data: { title: slug },
				slug,
				status: "published",
				locale,
			});
			if (!result.success) throw new Error(result.error.message);
		}
	});

	afterEach(async () => {
		await teardownTestDatabase(db);
	});

	async function createImportedTranslations() {
		const repo = new ContentRepository(db);
		const english = await repo.create({
			type: "post",
			id: "about",
			slug: "about",
			locale: "en",
			data: { title: "About" },
		});
		await repo.create({
			type: "post",
			id: "about-de",
			slug: "about",
			locale: "de",
			data: { title: "Über uns" },
			translationOf: english.id,
		});
		return repo;
	}

	it("scopes slug and exact ID candidates to the requested locale", async () => {
		await createImportedTranslations();
		const loader = emdashLoader();
		await runWithContext({ editMode: true, db }, async () => {
			for (const [locale, title] of [
				["de", "Über uns"],
				["en", "About"],
			] as const) {
				const entry = await loader.loadEntry!({ filter: { type: "post", id: "about", locale } });
				expect(entry?.data?.title).toBe(title);
			}
		});
	});

	it("publishes the resolved ID without changing its translated sibling", async () => {
		const repo = await createImportedTranslations();
		const sibling = await repo.findById("post", "about-de");
		const selected = await handleContentGet(db, "post", "about", "en");
		if (!selected.success) throw new Error(selected.error.message);
		expect(selected.data.item.id).toBe("about");
		const result = await handleContentPublish(db, "post", selected.data.item.id, {
			resolvedId: true,
			_rev: selected.data._rev,
		});
		expect(result.success).toBe(true);
		expect((await repo.findById("post", "about"))?.status).toBe("published");
		expect(await repo.findById("post", "about-de")).toEqual(sibling);
	});

	it("prefixes non-default locales the same way as the default database path", async () => {
		const loader = emdashLoader();

		const ids = await runWithContext({ editMode: false, db }, async () => ({
			en: (await loader.loadCollection!({ filter: { type: "post", locale: "en" } })).entries?.map(
				(entry) => entry.id,
			),
			de: (await loader.loadCollection!({ filter: { type: "post", locale: "de" } })).entries?.map(
				(entry) => entry.id,
			),
			entry: (await loader.loadEntry!({ filter: { type: "post", id: "my-post", locale: "en" } }))
				?.id,
		}));

		expect(ids).toEqual({ en: ["en/my-post"], de: ["mein-beitrag"], entry: "en/my-post" });
	});
});
