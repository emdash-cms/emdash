import { afterEach, beforeEach, expect, it } from "vitest";

import { ContentRepository } from "../../../../src/database/repositories/content.js";
import { TaxonomyRepository } from "../../../../src/database/repositories/taxonomy.js";
import {
	describeEachDialect,
	setupForDialectWithCollections,
	teardownForDialect,
	type DialectName,
	type DialectTestContext,
} from "../../../utils/test-db.js";

describeEachDialect("generateUniqueSlug", (dialectName: DialectName) => {
	let ctx: DialectTestContext;

	beforeEach(async () => {
		ctx = await setupForDialectWithCollections(dialectName);
	});

	afterEach(async () => {
		await teardownForDialect(ctx);
	});

	it("takes the next numeric suffix of the base content slug in the locale", async () => {
		const repo = new ContentRepository(ctx.db);
		for (const slug of ["hello", "hello-2", "hello-x", "hello-3-4", "hello2-7", "hellothere-9"]) {
			await repo.create({ type: "post", slug, data: { title: "Hello" } });
		}
		await repo.create({ type: "post", slug: "hello-8", data: { title: "Hello" }, locale: "fr" });

		expect(await repo.generateUniqueSlug("post", "Hello", "en")).toBe("hello-3");
		expect(await repo.generateUniqueSlug("post", "Hello")).toBe("hello-9");
	});

	it("suffixes an accented content title whose accent-free slug is taken", async () => {
		const repo = new ContentRepository(ctx.db);
		await repo.create({ type: "post", slug: "prijem", data: { title: "Prijem" } });

		expect(await repo.generateUniqueSlug("post", "příjem")).toBe("prijem-1");
		expect(await repo.generateUniqueSlug("post", "Příjem", "fr")).toBe("prijem");
		expect(await repo.generateUniqueSlug("post", "東京")).toBe("東京");
	});

	it("leaves a stored accented content slug out of the accent-free collision", async () => {
		const repo = new ContentRepository(ctx.db);
		await repo.create({ type: "post", slug: "příjem", data: { title: "Příjem" } });

		expect(await repo.generateUniqueSlug("post", "příjem")).toBe("prijem");
	});

	it("suffixes an accented term label whose accent-free slug is taken", async () => {
		const repo = new TaxonomyRepository(ctx.db);
		await repo.create({ name: "category", slug: "prijem", label: "Prijem" });

		expect(await repo.generateUniqueSlug("category", "příjem")).toBe("prijem-1");
		expect(await repo.generateUniqueSlug("category", "přijímání")).toBe("prijimani");
		expect(await repo.generateUniqueSlug("category", "東京")).toBe("東京");
	});

	it("takes the next numeric suffix of the base term slug", async () => {
		const repo = new TaxonomyRepository(ctx.db);
		for (const slug of ["news", "news-5", "news-x", "newsroom-9"]) {
			await repo.create({ name: "category", slug, label: "News" });
		}

		expect(await repo.generateUniqueSlug("category", "News")).toBe("news-6");
	});
});
