import { Role } from "@emdash-cms/auth";
import { afterEach, beforeEach, expect, it } from "vitest";

import { handleContentCreate } from "../../../src/api/handlers/content.js";
import { BylineRepository } from "../../../src/database/repositories/byline.js";
import { ContentRepository } from "../../../src/database/repositories/content.js";
import type { EmDashRuntime } from "../../../src/emdash-runtime.js";
import { connectMcpHarness, createTestRuntime, extractText } from "../../utils/mcp-runtime.js";
import {
	describeEachDialect,
	setupForDialectWithCollections,
	teardownForDialect,
	type DialectTestContext,
} from "../../utils/test-db.js";

describeEachDialect("credits without a byline in the entry's language", (dialect) => {
	let ctx: DialectTestContext;
	let runtime: EmDashRuntime;
	let bylines: BylineRepository;

	beforeEach(async () => {
		ctx = await setupForDialectWithCollections(dialect);
		runtime = createTestRuntime(ctx.db);
		bylines = new BylineRepository(ctx.db);
	});

	afterEach(async () => {
		await teardownForDialect(ctx);
	});

	/** A person with an English byline, and a French one unless `french` is false. */
	async function person(name: string, { french = true } = {}) {
		const slug = name.toLowerCase();
		const en = await bylines.create({ slug, displayName: name, locale: "en" });
		const translate = () =>
			bylines.create({ slug, displayName: name, locale: "fr", translationOf: en.id });
		return { en: en.id, fr: french ? (await translate()).id : "", group: en.id, translate };
	}

	/** An English entry with these credits, translated to French. Returns the French entry. */
	async function frenchEntry(credits: { bylineId: string; roleLabel?: string }[]) {
		const en = await handleContentCreate(ctx.db, "post", {
			data: { title: "Hello" },
			locale: "en",
			bylines: credits,
		});
		if (!en.success) throw new Error(en.error.message);
		const fr = await handleContentCreate(ctx.db, "post", {
			data: { title: "Bonjour" },
			locale: "fr",
			translationOf: en.data.item.id,
		});
		if (!fr.success) throw new Error(fr.error.message);
		return fr.data.item.id;
	}

	async function read(id: string) {
		const got = await runtime.handleContentGet("post", id);
		if (!got.success) throw new Error(got.error.message);
		return got.data.item;
	}

	async function shown(id: string) {
		return ((await read(id)).bylines ?? []).map((credit) => credit.byline.displayName);
	}

	async function save(id: string, credits: string[]) {
		const saved = await runtime.handleContentUpdate("post", id, {
			bylines: credits.map((bylineId) => ({ bylineId })),
		});
		if (!saved.success) throw new Error(saved.error.message);
		return saved.data.item;
	}

	it("keeps the credit, its place and its role when the shown credits change", async () => {
		const sam = await person("Sam");
		const lee = await person("Lee", { french: false });
		const kim = await person("Kim");
		const id = await frenchEntry([
			{ bylineId: sam.en },
			{ bylineId: lee.en, roleLabel: "Photographer" },
		]);
		expect(await shown(id)).toEqual(["Sam"]);

		await save(id, [sam.fr, kim.fr]);
		expect(await shown(id)).toEqual(["Sam", "Kim"]);

		await lee.translate();
		expect(await shown(id)).toEqual(["Sam", "Lee", "Kim"]);
		expect((await read(id)).bylines?.[1]?.roleLabel).toBe("Photographer");
	});

	it("keeps the credit when the only shown credit is removed and another is added", async () => {
		const sam = await person("Sam");
		const lee = await person("Lee", { french: false });
		const kim = await person("Kim");
		const id = await frenchEntry([{ bylineId: sam.en }, { bylineId: lee.en }]);

		await save(id, []);
		expect(await shown(id)).toEqual([]);
		await save(id, [kim.fr]);

		await lee.translate();
		expect((await shown(id)).toSorted()).toEqual(["Kim", "Lee"]);
	});

	it("keeps a first credit as the primary byline", async () => {
		const lee = await person("Lee", { french: false });
		const sam = await person("Sam");
		const kim = await person("Kim");
		const id = await frenchEntry([{ bylineId: lee.en }, { bylineId: sam.en }]);

		const saved = await save(id, [kim.fr, sam.fr]);

		expect(saved.primaryBylineId).toBe(lee.group);
		expect(saved.byline?.displayName).toBe("Kim");
		const stored = await new ContentRepository(ctx.db).findById("post", id);
		expect(stored?.primaryBylineId).toBe(lee.group);
		await lee.translate();
		expect(await shown(id)).toEqual(["Lee", "Kim", "Sam"]);
	});

	it("removes the credit once it is shown and left out", async () => {
		const sam = await person("Sam");
		const lee = await person("Lee", { french: false });
		const id = await frenchEntry([{ bylineId: sam.en }, { bylineId: lee.en }]);
		await save(id, [sam.fr]);
		await lee.translate();
		expect(await shown(id)).toEqual(["Sam", "Lee"]);

		await save(id, [sam.fr]);

		expect(await shown(id)).toEqual(["Sam"]);
	});

	it("places the credit where the save lists it, once", async () => {
		const sam = await person("Sam");
		const lee = await person("Lee", { french: false });
		const kim = await person("Kim");
		const id = await frenchEntry([{ bylineId: lee.en }, { bylineId: sam.en }]);

		await save(id, [sam.fr, kim.fr, lee.en]);

		await lee.translate();
		expect(await shown(id)).toEqual(["Sam", "Kim", "Lee"]);
	});

	it("clears every credit when an MCP client sends an empty list", async () => {
		const sam = await person("Sam");
		const lee = await person("Lee", { french: false });
		const id = await frenchEntry([{ bylineId: sam.en }, { bylineId: lee.en }]);
		const mcp = await connectMcpHarness({ db: ctx.db, userId: "user_admin", userRole: Role.ADMIN });
		try {
			const got = await runtime.handleContentGet("post", id);
			if (!got.success) throw new Error(got.error.message);
			const cleared = await mcp.client.callTool({
				name: "content_update",
				arguments: { collection: "post", id, bylines: [], _rev: got.data._rev },
			});
			expect(cleared.isError, extractText(cleared)).toBeFalsy();
		} finally {
			await mcp.cleanup();
		}

		expect((await read(id)).primaryBylineId).toBeNull();
		expect(await bylines.getContentBylines("post", id)).toEqual([]);
	});
});
