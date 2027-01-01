import { Role } from "@emdash-cms/auth";
import type { APIContext } from "astro";
import { afterEach, beforeEach, expect, it } from "vitest";

import { handleRevisionList } from "../../../src/api/handlers/revision.js";
import { GET as listRevisions } from "../../../src/astro/routes/api/content/[collection]/[id]/revisions.js";
import { ContentRepository } from "../../../src/database/repositories/content.js";
import { RevisionRepository } from "../../../src/database/repositories/revision.js";
import {
	describeEachDialect,
	setupForDialectWithCollections,
	teardownForDialect,
	type DialectTestContext,
} from "../../utils/test-db.js";

const USER = { id: "revision-list-user", role: Role.AUTHOR };

describeEachDialect("revision list resolves slugs", (dialect) => {
	let ctx: DialectTestContext;
	let entries: { en: { id: string }; fr: { id: string }; empty: { id: string } };

	beforeEach(async () => {
		ctx = await setupForDialectWithCollections(dialect);
		const content = new ContentRepository(ctx.db);
		const revisions = new RevisionRepository(ctx.db);
		const en = await content.create({
			type: "post",
			slug: "same-slug",
			locale: "en",
			data: { title: "English" },
		});
		const fr = await content.create({
			type: "post",
			slug: "same-slug",
			locale: "fr",
			translationOf: en.id,
			data: { title: "French" },
		});
		const empty = await content.create({
			type: "post",
			slug: "no-history",
			data: { title: "Empty" },
		});
		entries = { en, fr, empty };
		await revisions.create({
			collection: "post",
			entryId: en.id,
			data: { title: "English revision" },
		});
		await revisions.create({
			collection: "post",
			entryId: fr.id,
			data: { title: "French revision" },
		});
	});

	afterEach(async () => teardownForDialect(ctx));

	it("returns the same history for an entry ID and its slug, with locale disambiguation", async () => {
		const byId = await handleRevisionList(ctx.db, "post", entries.en.id);
		const bySlug = await handleRevisionList(ctx.db, "post", "same-slug", { locale: "en" });
		const byFrenchSlug = await handleRevisionList(ctx.db, "post", "same-slug", { locale: "fr" });

		expect(byId.success && byId.data?.items.map((item) => item.entryId)).toEqual([entries.en.id]);
		expect(bySlug).toEqual(byId);
		expect(await handleRevisionList(ctx.db, "post", "same-slug")).toEqual(byId);
		expect(byFrenchSlug.success && byFrenchSlug.data?.items.map((item) => item.entryId)).toEqual([
			entries.fr.id,
		]);
	});

	it("returns NOT_FOUND for an unknown ID, wrong collection, or missing collection", async () => {
		for (const [id, collection] of [
			["does-not-exist", "post"],
			[entries.en.id, "page"],
			[entries.en.id, "missing"],
		] as const) {
			const result = await handleRevisionList(ctx.db, collection, id);
			expect(result).toMatchObject({ success: false, error: { code: "NOT_FOUND" } });
		}
	});

	it("keeps trashed history accessible by ID but excludes trashed entries from slug lookup", async () => {
		const original = await handleRevisionList(ctx.db, "post", entries.en.id);
		const content = new ContentRepository(ctx.db);
		await content.delete("post", entries.en.id);

		expect(await handleRevisionList(ctx.db, "post", entries.en.id)).toEqual(original);
		expect(await handleRevisionList(ctx.db, "post", "same-slug", { locale: "en" })).toMatchObject({
			success: false,
			error: { code: "NOT_FOUND" },
		});
		const response = await get(entries.en.id);
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual(original);
	});

	it("keeps a valid entry with no history as an empty successful list", async () => {
		const result = await handleRevisionList(ctx.db, "post", entries.empty.id);
		expect(result).toMatchObject({ success: true, data: { items: [], total: 0 } });
	});

	function get(id: string, query = "", collection = "post") {
		return listRevisions({
			params: { collection, id },
			url: new URL(`http://localhost/_emdash/api/content/${collection}/${id}/revisions${query}`),
			locals: {
				emdash: {
					handleRevisionList: (
						collectionName: string,
						entryId: string,
						params: { limit?: number; locale?: string },
					) => handleRevisionList(ctx.db, collectionName, entryId, params),
				},
				user: USER,
			},
			// eslint-disable-next-line typescript/no-unsafe-type-assertion -- minimal route context
		} as unknown as APIContext);
	}

	it("returns the slug history from REST and 404 for missing content", async () => {
		const bySlug = await get("same-slug", "?locale=fr");
		expect(bySlug.status).toBe(200);
		const body = (await bySlug.json()) as {
			data: { items: Array<{ entryId: string }>; total: number };
		};
		expect(body.data.items.map((item) => item.entryId)).toEqual([entries.fr.id]);
		expect(body.data.total).toBe(1);

		for (const [id, collection] of [
			["does-not-exist", "post"],
			[entries.en.id, "page"],
			[entries.en.id, "missing"],
		] as const) {
			expect((await get(id, "", collection)).status).toBe(404);
		}
	});
});
