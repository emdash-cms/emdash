import { Role } from "@emdash-cms/auth";
import type { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { handleTaxonomyUpdate } from "../../../src/api/handlers/taxonomies.js";
import { GET, PUT } from "../../../src/astro/routes/api/schema/collections/[slug]/index.js";
import { GET as LIST, POST } from "../../../src/astro/routes/api/schema/collections/index.js";
import type { Database } from "../../../src/database/types.js";
import { SchemaRegistry } from "../../../src/schema/registry.js";
import type { FieldType } from "../../../src/schema/types.js";
import { setupEditorLayoutRace, type EditorLayoutRace } from "../../utils/editor-layout-race.js";
import {
	asInlineTransaction,
	describeEachDialect,
	setupForDialect,
	teardownForDialect,
} from "../../utils/test-db.js";
import type { DialectTestContext } from "../../utils/test-db.js";

type RouteContext = Parameters<typeof PUT>[0];

interface Envelope {
	success: boolean;
	data?: { item?: Record<string, unknown>; items?: Array<Record<string, unknown>> };
	error?: { code: string; message: string };
}

const POSTS_FIELDS: Array<[string, FieldType]> = [
	["title", "string"],
	["excerpt", "text"],
	["content", "portableText"],
];

const PROJECTS_FIELDS: Array<[string, FieldType]> = [
	["title", "string"],
	["summary", "text"],
	["client", "string"],
	["featured", "boolean"],
	["sku", "string"],
	["stock", "integer"],
	["content", "portableText"],
	["layout", "blocks"],
	["gallery", "repeater"],
];

function routeContext(
	db: Kysely<Database>,
	slug: string | undefined,
	method: string,
	body?: unknown,
	query = "",
): RouteContext {
	const path = `/_emdash/api/schema/collections${slug ? `/${slug}` : ""}${query}`;
	return {
		params: slug ? { slug } : {},
		url: new URL(`http://localhost${path}`),
		request: new Request(`http://localhost${path}`, {
			method,
			headers: { "Content-Type": "application/json", "X-EmDash-Request": "1" },
			body: body === undefined ? undefined : JSON.stringify(body),
		}),
		locals: {
			emdash: { db, invalidateUrlPatternCache: vi.fn() },
			user: { id: "admin-1", role: Role.ADMIN },
		},
	} as unknown as RouteContext;
}

async function createCollections(db: Kysely<Database>) {
	const registry = new SchemaRegistry(db);
	for (const [slug, label, fields] of [
		["posts", "Posts", POSTS_FIELDS],
		["projects", "Projects", PROJECTS_FIELDS],
	] as const) {
		await registry.createCollection({ slug, label });
		for (const [fieldSlug, type] of fields) {
			await registry.createField(slug, {
				slug: fieldSlug,
				label: fieldSlug,
				type,
				...(type === "repeater"
					? { validation: { subFields: [{ slug: "image", label: "Image", type: "image" }] } }
					: {}),
			});
		}
	}
}

describeEachDialect("schema API editor layout", (dialect) => {
	let ctx: DialectTestContext;

	beforeEach(async () => {
		ctx = await setupForDialect(dialect);
		await createCollections(ctx.db);
	});

	afterEach(async () => {
		await teardownForDialect(ctx);
	});

	function context(
		slug: string | undefined,
		method: string,
		body?: unknown,
		query = "",
	): RouteContext {
		return routeContext(ctx.db, slug, method, body, query);
	}

	async function put(slug: string, body: Record<string, unknown>) {
		const response = await PUT(context(slug, "PUT", body));
		return { status: response.status, body: (await response.json()) as Envelope };
	}

	async function get(slug: string, query = "") {
		const response = await GET(context(slug, "GET", undefined, query));
		expect(response.status).toBe(200);
		return ((await response.json()) as Envelope).data!.item!;
	}

	async function storedLayout(slug: string) {
		return (await new SchemaRegistry(ctx.db).getCollection(slug))?.editorLayout;
	}

	it("returns the default resolved layout before a layout is set", async () => {
		const item = await get("posts");
		expect(item.editorLayout).toBeUndefined();
		expect(item.resolvedEditorLayout).toEqual({
			title: "title",
			body: "content",
			header: ["terms", "title", "excerpt", "bylines", "publishedAt", "readingTime"],
			page: ["content"],
			panel: [],
			source: { header: "default", page: "default", panel: "default", body: "default" },
		});
	});

	it("round-trips a layout through the update and get endpoints", async () => {
		const editorLayout = {
			header: ["title", "summary", "client"],
			panel: [{ id: "inventory", label: "Inventory", fields: ["sku", "stock"] }, "featured"],
		};
		const resolvedEditorLayout = {
			title: "title",
			body: "content",
			header: ["title", "summary", "client"],
			page: ["content", "layout", "gallery"],
			panel: [{ id: "inventory", label: "Inventory", fields: ["sku", "stock"] }, "featured"],
			source: { header: "explicit", page: "default", panel: "explicit", body: "default" },
		};

		const updated = await put("projects", { editorLayout });
		expect(updated.status).toBe(200);
		expect(updated.body.data?.item).toMatchObject({ editorLayout, resolvedEditorLayout });

		expect(await get("projects")).toMatchObject({ editorLayout, resolvedEditorLayout });
		const withFields = await get("projects", "?includeFields=true");
		expect(withFields).toMatchObject({ editorLayout, resolvedEditorLayout });
		expect(Array.isArray(withFields.fields)).toBe(true);

		const list = (await (await LIST(context(undefined, "GET"))).json()) as Envelope;
		expect(list.data?.items?.find((item) => item.slug === "projects")?.editorLayout).toEqual(
			editorLayout,
		);
	});

	it("says why a header part doesn't show, on the write and on later reads, until it applies", async () => {
		const editorLayout = { header: ["title", "terms:tag", "terms:tags", "summary"] };
		const noTags = 'There is no taxonomy named "tags"';
		const updated = await put("projects", { editorLayout });
		expect(updated.status).toBe(200);
		const resolvedEditorLayout = {
			header: ["title", "summary"],
			notShown: [
				{
					item: "terms:tag",
					reason: expect.stringContaining(`The taxonomy "tag" isn't assigned to this collection.`),
				},
				{ item: "terms:tags", reason: `${noTags}, and this collection has none.` },
			],
		};
		expect(updated.body.data?.item).toMatchObject({ editorLayout, resolvedEditorLayout });
		expect(await get("projects")).toMatchObject({ editorLayout, resolvedEditorLayout });
		expect(await get("projects", "?includeFields=true")).toMatchObject({ resolvedEditorLayout });

		const assigned = await handleTaxonomyUpdate(ctx.db, "tag", {
			collections: ["posts", "projects"],
		});
		expect(assigned.success).toBe(true);
		expect((await get("projects")).resolvedEditorLayout).toMatchObject({
			header: ["title", "terms:tag", "summary"],
			notShown: [{ item: "terms:tags", reason: `${noTags}. This collection has: tag.` }],
		});

		await put("projects", { editorLayout: { header: ["title", "terms:tag"] } });
		expect((await get("projects")).resolvedEditorLayout).not.toHaveProperty("notShown");
	});

	it("merges each key, resets a key sent as null, and clears the setting with null", async () => {
		await put("projects", { editorLayout: { header: ["title", "summary"] } });
		await put("projects", { editorLayout: { panel: ["featured"] } });
		expect(await storedLayout("projects")).toEqual({
			header: ["title", "summary"],
			panel: ["featured"],
		});

		await put("projects", { editorLayout: { header: ["title", "client"] } });
		expect(await storedLayout("projects")).toEqual({
			header: ["title", "client"],
			panel: ["featured"],
		});

		const reset = await put("projects", { editorLayout: { panel: null } });
		expect(reset.status).toBe(200);
		expect(await storedLayout("projects")).toEqual({ header: ["title", "client"] });
		expect(reset.body.data?.item?.resolvedEditorLayout).toMatchObject({
			panel: [],
			source: { header: "explicit", panel: "default" },
		});

		const cleared = await put("projects", { editorLayout: null });
		expect(cleared.status).toBe(200);
		expect(cleared.body.data?.item?.editorLayout).toBeUndefined();
		expect(await storedLayout("projects")).toBeUndefined();
		expect(cleared.body.data?.item?.resolvedEditorLayout).toMatchObject({
			source: { header: "default", page: "default", panel: "default", body: "default" },
		});
	});

	it("keeps both keys when writes to different keys run at the same time", async () => {
		for (let round = 0; round < 5; round++) {
			await put("projects", { editorLayout: null });
			const responses = await Promise.all([
				put("projects", { editorLayout: { header: ["title", "summary"] } }),
				put("projects", { editorLayout: { panel: ["featured"] } }),
			]);
			expect(responses.map((response) => response.status)).toEqual([200, 200]);
			expect(await storedLayout("projects")).toEqual({
				header: ["title", "summary"],
				panel: ["featured"],
			});
		}
	});

	it("leaves the setting alone when editorLayout is omitted", async () => {
		await put("projects", { editorLayout: { panel: ["featured"] } });
		const updated = await put("projects", { label: "Work" });
		expect(updated.status).toBe(200);
		expect(await storedLayout("projects")).toEqual({ panel: ["featured"] });
	});

	it("accepts a write to one key while another stored key holds a stale name", async () => {
		await ctx.db
			.updateTable("_emdash_collections")
			.set({ editor_layout: JSON.stringify({ panel: ["deleted_field", "featured"], footer: [] }) })
			.where("slug", "=", "projects")
			.execute();

		const updated = await put("projects", { editorLayout: { header: ["title", "summary"] } });
		expect(updated.status).toBe(200);
		expect(await storedLayout("projects")).toEqual({
			panel: ["deleted_field", "featured"],
			footer: [],
			header: ["title", "summary"],
		});
		expect(updated.body.data?.item?.resolvedEditorLayout).toMatchObject({ panel: ["featured"] });
	});

	it("moves a field between places in one write, and refuses a write that leaves it in two", async () => {
		await put("posts", { editorLayout: { header: ["title", "excerpt"] } });

		const onlyPanel = await put("posts", { editorLayout: { panel: ["excerpt"] } });
		expect(onlyPanel.status).toBe(400);
		expect(onlyPanel.body.error).toEqual({
			code: "INVALID_EDITOR_LAYOUT",
			message:
				'"excerpt" is in both editorLayout.header and editorLayout.panel; a field can have only one place',
		});

		const moved = await put("posts", {
			editorLayout: { header: ["title"], panel: ["excerpt"] },
		});
		expect(moved.status).toBe(200);
		expect(await storedLayout("posts")).toEqual({ header: ["title"], panel: ["excerpt"] });
	});

	describe("errors", () => {
		it.each([
			{
				cause: "an unknown name in the header",
				slug: "posts",
				editorLayout: { header: ["title", "tags"] },
				message:
					'editorLayout.header "tags" is not a field on "posts" or a header part (fields: title, excerpt, content; parts: terms, terms:<taxonomy>, bylines, publishedAt, readingTime)',
			},
			{
				cause: "an unknown field",
				slug: "posts",
				editorLayout: { panel: ["featurd"] },
				message:
					'editorLayout.panel "featurd" is not a field on "posts" (fields: title, excerpt, content)',
			},
			{
				cause: "a type the place doesn't accept",
				slug: "projects",
				editorLayout: { panel: ["gallery"] },
				message:
					'editorLayout.panel cannot include "gallery": rich text, blocks and repeater fields need the page\'s width (got "repeater")',
			},
			{
				cause: "the title outside the header",
				slug: "posts",
				editorLayout: { panel: ["title"] },
				message:
					'editorLayout.panel cannot include "title": it is the title field and always shows in the header',
			},
			{
				cause: "the body in a group",
				slug: "projects",
				editorLayout: { page: [{ id: "intro", label: "Intro", fields: ["summary", "content"] }] },
				message:
					'editorLayout.page group "intro" cannot include "content": the body can\'t be in a group',
			},
			{
				cause: "a body of the wrong type",
				slug: "projects",
				editorLayout: { body: "layout" },
				message: 'editorLayout.body "layout" must be a Portable Text field (got "blocks")',
			},
			{
				cause: "an unknown item",
				slug: "projects",
				editorLayout: { panel: ["featured", { field: "sku", width: "half" }] },
				message:
					'editorLayout.panel item 1 is not a field slug or a group like {"id":"inventory","label":"Inventory","fields":["sku","stock"]}',
			},
			{
				cause: "a header part on the page",
				slug: "posts",
				editorLayout: { page: ["content", "terms:tag"] },
				message:
					'editorLayout.page cannot include "terms:tag": header parts show only in the header, and the settings panel already has the entry\'s terms, bylines and date',
			},
			{
				cause: "overlapping terms",
				slug: "posts",
				editorLayout: { header: ["terms", "title", "terms:tag"] },
				message:
					'editorLayout.header lists "terms" and "terms:tag"; "terms" already includes every taxonomy',
			},
			{
				cause: "one field in two places",
				slug: "posts",
				editorLayout: { header: ["title", "excerpt"], panel: ["excerpt"] },
				message:
					'"excerpt" is in both editorLayout.header and editorLayout.panel; a field can have only one place',
			},
			{
				cause: "a repeated item",
				slug: "projects",
				editorLayout: { panel: ["client", "featured", "client"] },
				message: 'editorLayout.panel lists "client" twice',
			},
			{
				cause: "an invalid group ID",
				slug: "projects",
				editorLayout: {
					panel: [{ id: "Project Info", label: "Project info", fields: ["client"] }],
				},
				message:
					'editorLayout.panel group id "Project Info" must use lowercase letters, digits and underscores, starting with a letter',
			},
			{
				cause: "a repeated group ID",
				slug: "projects",
				editorLayout: {
					page: [{ id: "inventory", label: "Stock", fields: ["stock"] }],
					panel: [{ id: "inventory", label: "Inventory", fields: ["sku"] }],
				},
				message: 'editorLayout has two groups with the id "inventory"',
			},
			{
				cause: "an empty group",
				slug: "projects",
				editorLayout: { panel: [{ id: "inventory", label: "Inventory", fields: [] }] },
				message: 'editorLayout.panel group "inventory" has no fields',
			},
			{
				cause: "an array",
				slug: "posts",
				editorLayout: ["title"],
				message: "editorLayout must be an object or null",
			},
			{
				cause: "a string",
				slug: "posts",
				editorLayout: "x",
				message: "editorLayout must be an object or null",
			},
			{
				cause: "an unknown key",
				slug: "posts",
				editorLayout: { columns: 2 },
				message:
					"editorLayout.columns is not supported by this version of EmDash (supported: header, page, panel, body)",
			},
		])(
			"returns 400 for $cause and keeps the stored layout",
			async ({ slug, editorLayout, message }) => {
				await put(slug, { editorLayout: { header: ["title"] } });

				const response = await put(slug, { editorLayout });
				expect(response.status).toBe(400);
				expect(response.body.error).toEqual({ code: "INVALID_EDITOR_LAYOUT", message });
				expect(await storedLayout(slug)).toEqual({ header: ["title"] });
			},
		);

		it("rejects writing the resolved layout", async () => {
			const response = await put("posts", {
				resolvedEditorLayout: { header: ["title"] },
			});
			expect(response.status).toBe(400);
			expect(response.body.error).toEqual({
				code: "INVALID_EDITOR_LAYOUT",
				message: "resolvedEditorLayout is read-only. Set editorLayout instead.",
			});
		});

		it.each([
			{
				key: "editorLayout",
				message: "Set editorLayout after the collection's fields exist, with an update.",
			},
			{
				key: "resolvedEditorLayout",
				message: "resolvedEditorLayout is read-only. Set editorLayout instead.",
			},
		])("rejects $key on create", async ({ key, message }) => {
			const response = await POST(
				context(undefined, "POST", { slug: "events", label: "Events", [key]: { header: [] } }),
			);
			expect(response.status).toBe(400);
			expect(((await response.json()) as Envelope).error).toEqual({
				code: "INVALID_EDITOR_LAYOUT",
				message,
			});
			expect(await new SchemaRegistry(ctx.db).getCollection("events")).toBeNull();
		});
	});
});

describe("schema API editor layout write conflicts", () => {
	let raced: EditorLayoutRace;

	beforeEach(async () => {
		raced = await setupEditorLayoutRace();
		await createCollections(raced.db);
	});

	afterEach(async () => {
		await raced.db.destroy();
	});

	it("returns 409 when other layout writes keep landing during an update", async () => {
		for (let write = 0; write < 10; write++) {
			raced.landBeforeNextLayoutWrite("projects", {
				panel: write % 2 === 0 ? ["featured"] : ["sku"],
			});
		}
		const response = await PUT(
			routeContext(asInlineTransaction(raced.db), "projects", "PUT", {
				editorLayout: { header: ["title", "summary"] },
			}),
		);
		expect(response.status).toBe(409);
		expect(((await response.json()) as Envelope).error).toEqual({
			code: "EDITOR_LAYOUT_CONFLICT",
			message:
				'The editor layout of "projects" was changed by another write at the same time. Try again.',
		});
	});
});
