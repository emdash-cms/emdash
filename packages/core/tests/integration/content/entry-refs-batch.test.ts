import { sql } from "kysely";
import { afterEach, beforeEach, expect, it } from "vitest";

import { resolveEntriesForWrite } from "../../../src/content/entry-ref.js";
import { ContentRepository } from "../../../src/database/repositories/content.js";
import { ContentAmbiguousLocaleError } from "../../../src/database/repositories/types.js";
import {
	describeEachDialect,
	setupForDialectWithCollections,
	teardownForDialect,
	type DialectTestContext,
} from "../../utils/test-db.js";

const ID_SHAPED = "01ARZ3NDEKTSV4RRFFQ69G5FAV";

describeEachDialect("resolving many entry references at once", (dialect) => {
	let ctx: DialectTestContext;
	let repo: ContentRepository;

	beforeEach(async () => {
		ctx = await setupForDialectWithCollections(dialect);
		repo = new ContentRepository(ctx.db);
	});

	afterEach(async () => {
		await teardownForDialect(ctx);
	});

	async function entry(
		slug: string,
		locale: string,
		options: { id?: string; trashed?: boolean } = {},
	) {
		const item = await repo.create({
			type: "post",
			id: options.id,
			slug: `fixture-${slug}-${locale}`,
			locale,
			data: { title: slug },
		});
		await sql`
			UPDATE ec_post
			SET slug = ${slug}, deleted_at = ${options.trashed ? new Date().toISOString() : null}
			WHERE id = ${item.id}
		`.execute(ctx.db);
		return item.id;
	}

	function ids(map: Map<string, { id: string }>) {
		return Object.fromEntries(Array.from(map, ([identifier, item]) => [identifier, item.id]));
	}

	it("prefers an ID match over a slug match", async () => {
		const bySlug = await entry("beta", "en");
		const byId = await entry("other", "en", { id: "beta" });

		expect(ids(await resolveEntriesForWrite(repo, "post", ["beta"]))).toEqual({ beta: byId });
		expect(ids(await repo.findManyByIdOrSlug("post", ["beta"]))).toEqual({ beta: byId });
		expect(bySlug).not.toBe(byId);
	});

	it("matches a value with the form of an entry ID as an ID only on writes", async () => {
		const legacy = await entry(ID_SHAPED, "en");

		expect(ids(await resolveEntriesForWrite(repo, "post", [ID_SHAPED, legacy]))).toEqual({
			[legacy]: legacy,
		});
		expect(ids(await repo.findManyByIdOrSlug("post", [ID_SHAPED]))).toEqual({
			[ID_SHAPED]: legacy,
		});
	});

	it("leaves out trashed entries", async () => {
		const trashed = await entry("gone", "en", { trashed: true });

		expect(ids(await resolveEntriesForWrite(repo, "post", ["gone", trashed]))).toEqual({});
		expect(ids(await repo.findManyByIdOrSlug("post", ["gone", trashed]))).toEqual({});
	});

	it("refuses a write by a slug in several locales, and reads the default locale's entry", async () => {
		const en = await entry("shared", "en");
		await entry("shared", "fr");
		const fr = await entry("seul", "fr");

		await expect(resolveEntriesForWrite(repo, "post", ["seul", "shared"])).rejects.toBeInstanceOf(
			ContentAmbiguousLocaleError,
		);
		expect(ids(await resolveEntriesForWrite(repo, "post", ["seul"]))).toEqual({ seul: fr });
		expect(ids(await repo.findManyByIdOrSlug("post", ["shared", "seul"]))).toEqual({
			shared: en,
			seul: fr,
		});
	});
});
