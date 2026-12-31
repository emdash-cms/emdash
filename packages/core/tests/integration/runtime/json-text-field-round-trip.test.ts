import { afterEach, beforeEach, expect, it } from "vitest";

import { ContentRepository } from "../../../src/database/repositories/content.js";
import { SchemaRegistry } from "../../../src/schema/registry.js";
import { createTestRuntime } from "../../utils/mcp-runtime.js";
import {
	describeEachDialect,
	setupForDialect,
	teardownForDialect,
	type DialectTestContext,
} from "../../utils/test-db.js";

describeEachDialect("JSON-looking values in string and text fields", (dialect) => {
	let ctx: DialectTestContext;

	beforeEach(async () => {
		ctx = await setupForDialect(dialect);
		const schema = new SchemaRegistry(ctx.db);
		await schema.createCollection({
			slug: "pages",
			label: "Pages",
			supports: ["drafts", "revisions"],
		});
		await schema.createField("pages", { slug: "title", label: "Title", type: "string" });
		await schema.createField("pages", { slug: "json_ld", label: "JSON-LD", type: "text" });
	});

	afterEach(async () => {
		await teardownForDialect(ctx);
	});

	it.each([
		["title", "[2026]"],
		["title", '{ "year": 2026 }'],
		["json_ld", '{ "@type": "WebPage" }'],
		["json_ld", '[ { "id": 12345678901234567890 } ]'],
		["json_ld", ' \n{ "@type": "WebPage" }\n'],
		["json_ld", "{not JSON}"],
	])("saves back the exact text read from %s: %s", async (field, value) => {
		const runtime = createTestRuntime(ctx.db);
		const created = await runtime.handleContentCreate("pages", { data: { [field]: value } });
		if (!created.success) throw new Error(created.error.message);
		const id = created.data.item.id;

		const read = await runtime.handleContentGet("pages", id);
		if (!read.success) throw new Error(read.error.message);
		expect.soft(read.data.item.data[field]).toBe(value);

		const saved = await runtime.handleContentUpdate("pages", id, { data: read.data.item.data });
		expect(saved).toMatchObject({ success: true });
	});

	it("does not rewrite an untouched text field on publish", async () => {
		const runtime = createTestRuntime(ctx.db);
		const value = '{ "id": 12345678901234567890 }';
		const created = await runtime.handleContentCreate("pages", {
			data: { title: "A", json_ld: value },
			status: "published",
		});
		if (!created.success) throw new Error(created.error.message);
		const id = created.data.item.id;

		expect(await runtime.handleContentUpdate("pages", id, { data: { title: "B" } })).toMatchObject({
			success: true,
		});
		expect(await runtime.handleContentPublish("pages", id)).toMatchObject({ success: true });

		const row = await ctx.db
			.selectFrom("ec_pages" as never)
			.select("json_ld" as never)
			.where("id" as never, "=", id as never)
			.executeTakeFirstOrThrow();
		expect((row as { json_ld: string }).json_ld).toBe(value);
	});

	it("preserves text in lists, slug lookups, translations, trash and restore alongside structured fields", async () => {
		const schema = new SchemaRegistry(ctx.db);
		await schema.createField("pages", { slug: "metadata", label: "Metadata", type: "json" });
		await schema.createField("pages", { slug: "picture", label: "Picture", type: "image" });
		await schema.createField("pages", { slug: "code", label: "Code", type: "slug" });
		const repo = new ContentRepository(ctx.db);
		const data = {
			title: "[2026]",
			json_ld: '{ "id": 12345678901234567890 }',
			code: "[2026]",
			metadata: { year: 2026 },
			picture: { src: "/photo.jpg", alt: "Photo" },
		};
		const created = await repo.create({ type: "pages", slug: "page", data });
		expect(created.data).toEqual(data);
		expect((await repo.findMany("pages")).items[0].data).toEqual(data);
		expect((await repo.findBySlug("pages", "page"))?.data).toEqual(data);
		expect((await repo.findTranslations("pages", created.translationGroup!))[0].data).toEqual(data);
		await repo.delete("pages", created.id);
		expect((await repo.findTrashed("pages")).items[0].data).toEqual(data);
		expect((await repo.findByIdIncludingTrashed("pages", created.id))?.data).toEqual(data);
		expect((await repo.restore("pages", created.id))?.data).toEqual(data);
	});
});
