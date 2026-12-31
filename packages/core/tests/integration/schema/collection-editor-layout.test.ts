import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { columnExists } from "../../../src/database/dialect-helpers.js";
import { up } from "../../../src/database/migrations/103_collection_editor_layout.js";
import { SchemaRegistry } from "../../../src/schema/registry.js";
import { setupEditorLayoutRace, type EditorLayoutRace } from "../../utils/editor-layout-race.js";
import {
	asInlineTransaction,
	describeEachDialect,
	setupForDialect,
	teardownForDialect,
} from "../../utils/test-db.js";
import type { DialectTestContext } from "../../utils/test-db.js";

describeEachDialect("collection editor layout storage", (dialect) => {
	let ctx: DialectTestContext;
	let registry: SchemaRegistry;

	beforeEach(async () => {
		ctx = await setupForDialect(dialect);
		registry = new SchemaRegistry(ctx.db);
		await registry.createCollection({ slug: "projects", label: "Projects" });
		for (const [slug, type] of [
			["title", "string"],
			["summary", "text"],
			["client", "string"],
			["year", "string"],
			["featured", "boolean"],
			["sku", "string"],
			["content", "portableText"],
		] as const) {
			await registry.createField("projects", { slug, label: slug, type });
		}
	});

	afterEach(async () => {
		await teardownForDialect(ctx);
	});

	it("adds the column, and the migration can run again", async () => {
		expect(await columnExists(ctx.db, "_emdash_collections", "editor_layout")).toBe(true);
		await up(ctx.db);
		expect(await columnExists(ctx.db, "_emdash_collections", "editor_layout")).toBe(true);
	});

	it("has no editor layout until one is set", async () => {
		expect((await registry.getCollection("projects"))?.editorLayout).toBeUndefined();
	});

	it("stores a layout and reads it back from every collection read", async () => {
		const layout = {
			header: ["title", "summary", "client"],
			panel: [{ id: "inventory", label: "Inventory", fields: ["sku"] }, "featured"],
		};
		const updated = await registry.updateCollection("projects", { editorLayout: layout });
		expect(updated.editorLayout).toEqual(layout);
		expect((await registry.getCollection("projects"))?.editorLayout).toEqual(layout);
		expect(
			(await registry.listCollections()).find((c) => c.slug === "projects")?.editorLayout,
		).toEqual(layout);
		expect(
			(await registry.listCollectionsWithFields()).find((c) => c.slug === "projects")?.editorLayout,
		).toEqual(layout);
	});

	it("rejects an invalid layout without changing the stored one", async () => {
		await registry.updateCollection("projects", { editorLayout: { panel: ["featured"] } });
		await expect(
			registry.updateCollection("projects", { editorLayout: { panel: ["content"] } }),
		).rejects.toMatchObject({
			code: "INVALID_EDITOR_LAYOUT",
			message:
				'editorLayout.panel cannot include "content": rich text, blocks and repeater fields need the page\'s width (got "portableText")',
		});
		expect((await registry.getCollection("projects"))?.editorLayout).toEqual({
			panel: ["featured"],
		});
	});

	it("removes a deleted field from every list and group", async () => {
		await registry.updateCollection("projects", {
			editorLayout: {
				header: ["title", "summary"],
				page: [{ id: "credits", label: "Credits", fields: ["client", "year"] }],
				panel: ["featured"],
			},
		});
		await registry.deleteField("projects", "client");

		expect((await registry.getCollection("projects"))?.editorLayout).toEqual({
			header: ["title", "summary"],
			page: [{ id: "credits", label: "Credits", fields: ["year"] }],
			panel: ["featured"],
		});
	});

	it("removes a group when its last field is deleted", async () => {
		await registry.updateCollection("projects", {
			editorLayout: {
				panel: ["featured", { id: "inventory", label: "Inventory", fields: ["sku"] }],
			},
		});
		await registry.deleteField("projects", "sku");

		expect((await registry.getCollection("projects"))?.editorLayout).toEqual({
			panel: ["featured"],
		});
	});

	it("clears titleField and prunes the layout in the same field deletion", async () => {
		await registry.updateCollection("projects", {
			titleField: "client",
			editorLayout: { header: ["client", "year"] },
		});
		await registry.deleteField("projects", "client");

		const collection = await registry.getCollection("projects");
		expect(collection?.titleField).toBeUndefined();
		expect(collection?.editorLayout).toEqual({ header: ["year"] });
	});

	it("removes the title field from the page and panel when deleting titleField's field makes it the title", async () => {
		await registry.updateCollection("projects", {
			titleField: "client",
			editorLayout: { page: ["content", "title"], panel: ["sku"] },
		});
		await registry.deleteField("projects", "client");
		expect((await registry.getCollection("projects"))?.editorLayout).toEqual({
			page: ["content"],
			panel: ["sku"],
		});

		await registry.updateCollection("projects", { editorLayout: { header: ["title"] } });
		await registry.updateField("projects", "title", { type: "text" });
		await expect(
			registry.updateCollection("projects", { editorLayout: { header: ["title", "year"] } }),
		).resolves.toMatchObject({ editorLayout: { header: ["title", "year"] } });
	});

	it("removes a field from the page and panel when titleField is set to it", async () => {
		await registry.updateCollection("projects", {
			editorLayout: {
				page: ["client"],
				panel: [{ id: "people", label: "People", fields: ["year"] }, "featured"],
			},
		});
		await registry.updateCollection("projects", { titleField: "client" });
		expect((await registry.getCollection("projects"))?.editorLayout).toEqual({
			page: [],
			panel: [{ id: "people", label: "People", fields: ["year"] }, "featured"],
		});

		await registry.updateCollection("projects", { titleField: "year" });
		expect((await registry.getCollection("projects"))?.editorLayout).toEqual({
			page: [],
			panel: ["featured"],
		});
	});

	it.each([null, ""])(
		"removes the default title field from the panel when titleField is cleared with %j",
		async (cleared) => {
			await registry.updateCollection("projects", {
				titleField: "client",
				editorLayout: { page: ["summary"], panel: ["title", "year"] },
			});

			await registry.updateCollection("projects", { titleField: cleared });

			const collection = await registry.getCollection("projects");
			expect(collection?.titleField).toBeUndefined();
			expect(collection?.editorLayout).toEqual({ page: ["summary"], panel: ["year"] });
		},
	);

	it("removes a field from the panel when a type change makes it the title", async () => {
		await registry.createCollection({ slug: "notes", label: "Notes" });
		await registry.createField("notes", { slug: "title", label: "Title", type: "text" });
		await registry.createField("notes", { slug: "flag", label: "Flag", type: "boolean" });
		await registry.updateCollection("notes", { editorLayout: { panel: ["title", "flag"] } });

		await registry.updateField("notes", "title", { type: "string" });

		expect((await registry.getCollection("notes"))?.editorLayout).toEqual({ panel: ["flag"] });
	});

	it("keeps the layout through an admin settings write, and the admin settings through a layout write", async () => {
		await registry.updateCollection("projects", {
			admin: { listColumns: ["client", "year"], quickCreate: false },
		});
		await registry.updateCollection("projects", { editorLayout: { panel: ["featured"] } });
		expect(await registry.getCollection("projects")).toMatchObject({
			admin: { listColumns: ["client", "year"], quickCreate: false },
			editorLayout: { panel: ["featured"] },
		});

		await registry.updateCollection("projects", { admin: { listColumns: ["year"] } });
		expect(await registry.getCollection("projects")).toMatchObject({
			admin: { listColumns: ["year"] },
			editorLayout: { panel: ["featured"] },
		});
	});

	it("treats a stored value that isn't a JSON object as no setting", async () => {
		await ctx.db
			.updateTable("_emdash_collections")
			.set({ editor_layout: '["featured"]' })
			.where("slug", "=", "projects")
			.execute();
		expect((await registry.getCollection("projects"))?.editorLayout).toBeUndefined();

		await registry.updateCollection("projects", { editorLayout: { panel: ["featured"] } });
		expect((await registry.getCollection("projects"))?.editorLayout).toEqual({
			panel: ["featured"],
		});
	});
});

describe("collection editor layout writes racing another write, statement by statement", () => {
	let raced: EditorLayoutRace;
	let registry: SchemaRegistry;

	beforeEach(async () => {
		raced = await setupEditorLayoutRace();
		registry = new SchemaRegistry(asInlineTransaction(raced.db));
		await registry.createCollection({ slug: "projects", label: "Projects" });
		for (const [slug, type] of [
			["title", "string"],
			["summary", "text"],
			["client", "string"],
			["featured", "boolean"],
			["sku", "string"],
			["content", "portableText"],
		] as const) {
			await registry.createField("projects", { slug, label: slug, type });
		}
	});

	afterEach(async () => {
		await raced.db.destroy();
	});

	it("merges an update into a layout write that landed after the update read it", async () => {
		raced.landBeforeNextLayoutWrite("projects", { panel: ["featured"] });
		await registry.updateCollection("projects", {
			label: "Work",
			editorLayout: { header: ["title", "summary"] },
		});

		const collection = await registry.getCollection("projects");
		expect(collection?.label).toBe("Work");
		expect(collection?.editorLayout).toEqual({
			header: ["title", "summary"],
			panel: ["featured"],
		});
	});

	it("checks the update again against the layout that landed", async () => {
		raced.landBeforeNextLayoutWrite("projects", { panel: ["client"] });
		await expect(
			registry.updateCollection("projects", {
				label: "Work",
				editorLayout: { header: ["title", "client"] },
			}),
		).rejects.toMatchObject({
			code: "INVALID_EDITOR_LAYOUT",
			message:
				'"client" is in both editorLayout.header and editorLayout.panel; a field can have only one place',
		});

		const collection = await registry.getCollection("projects");
		expect(collection?.label).toBe("Projects");
		expect(collection?.editorLayout).toEqual({ panel: ["client"] });
	});

	it("fails with a conflict, writing nothing, when other writes keep landing", async () => {
		for (let write = 0; write < 10; write++) {
			raced.landBeforeNextLayoutWrite("projects", {
				panel: write % 2 === 0 ? ["featured"] : ["client"],
			});
		}
		await expect(
			registry.updateCollection("projects", {
				label: "Work",
				editorLayout: { header: ["title", "summary"] },
			}),
		).rejects.toMatchObject({
			code: "EDITOR_LAYOUT_CONFLICT",
			message:
				'The editor layout of "projects" was changed by another write at the same time. Try again.',
		});

		const collection = await registry.getCollection("projects");
		expect(collection?.label).toBe("Projects");
		expect(collection?.editorLayout?.header).toBeUndefined();
	});

	it("keeps a layout write that landed while a field was deleted", async () => {
		await registry.updateCollection("projects", { editorLayout: { panel: ["featured", "sku"] } });
		raced.landBeforeNextLayoutWrite("projects", {
			panel: ["featured", "sku"],
			header: ["title", "summary"],
		});
		await registry.deleteField("projects", "sku");

		expect((await registry.getCollection("projects"))?.editorLayout).toEqual({
			panel: ["featured"],
			header: ["title", "summary"],
		});
	});

	it("keeps a layout write that landed while a type change pruned the layout", async () => {
		await registry.createCollection({ slug: "notes", label: "Notes" });
		for (const [slug, type] of [
			["title", "text"],
			["flag", "boolean"],
			["note", "text"],
		] as const) {
			await registry.createField("notes", { slug, label: slug, type });
		}
		await registry.updateCollection("notes", { editorLayout: { panel: ["title", "flag"] } });
		raced.landBeforeNextLayoutWrite("notes", { panel: ["title", "flag"], header: ["note"] });
		await registry.updateField("notes", "title", { type: "string" });

		expect((await registry.getCollection("notes"))?.editorLayout).toEqual({
			panel: ["flag"],
			header: ["note"],
		});
	});
});
