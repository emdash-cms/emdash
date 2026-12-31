import { Role } from "@emdash-cms/auth";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { handleContentCreate } from "../../../src/api/handlers/content.js";
import { PUT } from "../../../src/astro/routes/api/content/[collection]/[id].js";
import { BylineRepository } from "../../../src/database/repositories/byline.js";
import { ContentRepository } from "../../../src/database/repositories/content.js";
import type { EmDashRuntime } from "../../../src/emdash-runtime.js";
import { SchemaRegistry } from "../../../src/schema/registry.js";
import {
	connectMcpHarness,
	createTestRuntime,
	extractText,
	handlersFromRuntime,
} from "../../utils/mcp-runtime.js";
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

	async function put(id: string, body: Record<string, unknown>) {
		const url = `http://localhost/_emdash/api/content/post/${id}`;
		const response = await PUT({
			params: { collection: "post", id },
			request: new Request(url, {
				method: "PUT",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(body),
			}),
			url: new URL(url),
			locals: {
				emdash: handlersFromRuntime(runtime),
				user: { id: "user_admin", role: Role.ADMIN },
			},
			cache: { enabled: false, invalidate: vi.fn() },
		} as unknown as Parameters<typeof PUT>[0]);
		expect(response.status, await response.clone().text()).toBe(200);
		return read(id);
	}

	/** Save a list edited from a read of the entry, as the admin does. */
	function save(id: string, credits: string[]) {
		return put(id, {
			bylines: credits.map((bylineId) => ({ bylineId })),
			keepHiddenBylines: true,
		});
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

	it("replaces every credit when a client doesn't ask to keep the hidden ones", async () => {
		const sam = await person("Sam");
		const lee = await person("Lee", { french: false });
		const kim = await person("Kim");
		const credits = [{ bylineId: sam.en }, { bylineId: lee.en }];
		const replaced = await frenchEntry(credits);
		const cleared = await frenchEntry(credits);

		await put(replaced, { bylines: [{ bylineId: sam.fr }, { bylineId: kim.fr }] });
		await put(cleared, { bylines: [] });

		await lee.translate();
		expect(await shown(replaced)).toEqual(["Sam", "Kim"]);
		expect(await shown(cleared)).toEqual([]);
		expect((await read(cleared)).primaryBylineId).toBeNull();
	});

	it("keeps the credit when an MCP client changes the list, and clears it with an empty one", async () => {
		const sam = await person("Sam");
		const lee = await person("Lee", { french: false });
		const kim = await person("Kim");
		const id = await frenchEntry([{ bylineId: sam.en }, { bylineId: lee.en }]);
		const mcp = await connectMcpHarness({ db: ctx.db, userId: "user_admin", userRole: Role.ADMIN });
		const update = async (credits: string[]) => {
			const got = await runtime.handleContentGet("post", id);
			if (!got.success) throw new Error(got.error.message);
			const updated = await mcp.client.callTool({
				name: "content_update",
				arguments: {
					collection: "post",
					id,
					bylines: credits.map((bylineId) => ({ bylineId })),
					_rev: got.data._rev,
				},
			});
			expect(updated.isError, extractText(updated)).toBeFalsy();
			return (await bylines.getContentBylines("post", id, { locale: "en" })).map(
				(credit) => credit.byline.displayName,
			);
		};
		try {
			expect(await update([kim.fr])).toEqual(["Kim", "Lee"]);
			expect(await update([])).toEqual([]);
		} finally {
			await mcp.cleanup();
		}
		expect((await read(id)).primaryBylineId).toBeNull();
	});

	it("leaves the live entry alone when a draft save carries the option without bylines", async () => {
		const registry = new SchemaRegistry(ctx.db);
		await registry.createCollection({
			slug: "notes",
			label: "Notes",
			labelSingular: "Note",
			supports: ["drafts", "revisions"],
		});
		await registry.createField("notes", { slug: "title", label: "Title", type: "string" });
		const note = await handleContentCreate(ctx.db, "notes", { data: { title: "One" } });
		if (!note.success) throw new Error(note.error.message);

		const saved = await runtime.handleContentUpdate("notes", note.data.item.id, {
			data: { title: "Two" },
			keepHiddenBylines: true,
		});

		expect(saved).toMatchObject({ success: true, liveContentChanged: false });
	});
});
