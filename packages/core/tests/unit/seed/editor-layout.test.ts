import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import type { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { handleSchemaCollectionGet } from "../../../src/api/handlers/schema.js";
import { exportSeed } from "../../../src/cli/commands/export-seed.js";
import type { Database } from "../../../src/database/types.js";
import { SchemaRegistry } from "../../../src/schema/registry.js";
import { applySeed } from "../../../src/seed/apply.js";
import type { SeedCollection, SeedFile } from "../../../src/seed/types.js";
import { validateSeed } from "../../../src/seed/validate.js";
import { setupTestDatabase, teardownTestDatabase } from "../../utils/test-db.js";

const TEMPLATES = resolve(import.meta.dirname, "../../../../../templates");

function projects(editorLayout?: SeedCollection["editorLayout"]): SeedCollection {
	return {
		slug: "projects",
		label: "Projects",
		...(editorLayout ? { editorLayout } : {}),
		fields: [
			{ slug: "title", label: "Title", type: "string" },
			{ slug: "summary", label: "Summary", type: "text" },
			{ slug: "client", label: "Client", type: "string" },
			{ slug: "featured", label: "Featured", type: "boolean" },
			{ slug: "content", label: "Content", type: "portableText" },
		],
	};
}

function seedWith(...collections: SeedCollection[]): SeedFile {
	return { version: "1", collections };
}

async function resolvedLayout(db: Kysely<Database>, slug: string) {
	const result = await handleSchemaCollectionGet(db, slug);
	if (!result.success) throw new Error(result.error.message);
	return result.data.item.resolvedEditorLayout;
}

describe("seed editor layouts", () => {
	let db: Kysely<Database>;

	beforeEach(async () => {
		db = await setupTestDatabase();
	});

	afterEach(async () => {
		await teardownTestDatabase(db);
	});

	describe("validation", () => {
		it("accepts a layout that names the collection's declared fields", () => {
			const result = validateSeed(
				seedWith(projects({ header: ["title", "summary", "client"], panel: ["featured"] })),
			);
			expect(result.errors).toEqual([]);
		});

		it("rejects a layout that names an undeclared field", () => {
			const result = validateSeed(seedWith(projects({ panel: ["featurd"] })));
			expect(result.errors).toEqual([
				'collections[0]: editorLayout.panel "featurd" is not a field on "projects" (fields: title, summary, client, featured, content)',
			]);
		});

		it("accepts terms:<taxonomy> before the taxonomy exists", () => {
			const result = validateSeed(seedWith(projects({ header: ["title", "terms:discipline"] })));
			expect(result.errors).toEqual([]);
			expect(result.warnings).toEqual([]);
		});

		it("warns about a header part that the seed's own taxonomies and fields leave out", () => {
			const seed = {
				...seedWith(projects({ header: ["terms:tags", "title", "terms:tag", "terms:genre"] })),
				taxonomies: [
					{ name: "tag", label: "Tags", hierarchical: false, collections: ["projects"] },
					{ name: "genre", label: "Genres", hierarchical: false, collections: ["posts"] },
				],
			};
			const result = validateSeed(seed);
			expect(result.valid).toBe(true);
			expect(result.warnings).toEqual([
				'collections[0].editorLayout.header: "terms:tags" won\'t show, going by this seed alone. There is no taxonomy named "tags". This collection has: tag.',
				'collections[0].editorLayout.header: "terms:genre" won\'t show, going by this seed alone. The taxonomy "genre" isn\'t assigned to this collection. Add the collection to that taxonomy\'s collections to show its terms.',
			]);
		});

		it("checks the title against the seed's titleField", () => {
			const collection = { ...projects({ panel: ["client"] }), titleField: "client" };
			expect(validateSeed(seedWith(collection)).errors).toEqual([
				'collections[0]: editorLayout.panel cannot include "client": it is the title field and always shows in the header',
			]);
		});
	});

	describe("apply", () => {
		it("sets the layout after the collection's fields exist", async () => {
			await applySeed(
				db,
				seedWith({
					...projects({ header: ["client", "summary"], panel: ["featured"] }),
					titleField: "client",
				}),
			);

			expect(await resolvedLayout(db, "projects")).toEqual({
				title: "client",
				body: "content",
				header: ["client", "summary"],
				page: ["title", "content"],
				panel: ["featured"],
				source: { header: "explicit", page: "default", panel: "explicit", body: "default" },
			});
		});

		it("replaces the whole setting of an existing collection when the seed declares a layout", async () => {
			await applySeed(db, seedWith(projects()));
			await db
				.updateTable("_emdash_collections")
				.set({ editor_layout: JSON.stringify({ header: ["title", "client"], footer: ["terms"] }) })
				.where("slug", "=", "projects")
				.execute();

			await applySeed(db, seedWith(projects({ panel: ["featured"] })), { onConflict: "update" });

			expect((await new SchemaRegistry(db).getCollection("projects"))?.editorLayout).toEqual({
				panel: ["featured"],
			});
		});

		it("rejects a layout that fails against the stored titleField before writing the collection", async () => {
			await applySeed(db, seedWith({ ...projects(), titleField: "client" }));
			const base = projects({ panel: ["client"] });
			const seed = seedWith({
				...base,
				label: "Work",
				fields: [...base.fields, { slug: "notes", label: "Notes", type: "text" }],
			});
			expect(validateSeed(seed).errors).toEqual([]);

			await expect(applySeed(db, seed, { onConflict: "update" })).rejects.toMatchObject({
				code: "INVALID_EDITOR_LAYOUT",
				message:
					'editorLayout.panel cannot include "client": it is the title field and always shows in the header',
			});
			const collection = await new SchemaRegistry(db).getCollectionWithFields("projects");
			expect(collection?.label).toBe("Projects");
			expect(collection?.fields.map((field) => field.slug)).not.toContain("notes");
			expect(collection?.editorLayout).toBeUndefined();
		});

		it("leaves the setting unchanged when the seed omits the layout", async () => {
			await applySeed(db, seedWith(projects({ panel: ["featured"] })));
			await applySeed(db, seedWith(projects()), { onConflict: "update" });

			expect((await new SchemaRegistry(db).getCollection("projects"))?.editorLayout).toEqual({
				panel: ["featured"],
			});
		});
	});

	describe("export-seed", () => {
		it("round-trips the layout without names that fail the resolver's checks", async () => {
			await applySeed(db, seedWith(projects()));
			await db
				.updateTable("_emdash_collections")
				.set({
					editor_layout: JSON.stringify({
						header: ["title", "subtitle", "summary"],
						panel: [{ id: "flags", label: "Flags", fields: ["featured", "archived"] }],
						columns: 2,
					}),
				})
				.where("slug", "=", "projects")
				.execute();

			const exported = await exportSeed(db);
			const collection = exported.collections?.find((c) => c.slug === "projects");
			expect(collection?.editorLayout).toEqual({
				header: ["title", "summary"],
				panel: [{ id: "flags", label: "Flags", fields: ["featured"] }],
			});
			expect(validateSeed(exported).errors).toEqual([]);

			const restored = await setupTestDatabase();
			try {
				await applySeed(restored, exported);
				expect(
					(await new SchemaRegistry(restored).getCollection("projects"))?.editorLayout,
				).toEqual(collection?.editorLayout);
			} finally {
				await teardownTestDatabase(restored);
			}
		});

		it("omits editorLayout when none is set", async () => {
			await applySeed(db, seedWith(projects()));
			const exported = await exportSeed(db);
			expect(
				exported.collections?.find((c) => c.slug === "projects")?.editorLayout,
			).toBeUndefined();
		});
	});

	describe("template seeds", () => {
		it.each([
			{
				templates: ["blog", "blog-cloudflare"],
				collection: "posts",
				header: [
					"terms:tag",
					"title",
					"excerpt",
					"bylines",
					"publishedAt",
					"readingTime",
					"featured_image",
				],
				page: ["content"],
				panel: [],
			},
			{
				templates: ["starter", "starter-cloudflare"],
				collection: "posts",
				header: ["featured_image", "title", "publishedAt", "terms:category"],
				page: ["content"],
				panel: ["excerpt"],
			},
			{
				templates: ["portfolio", "portfolio-cloudflare"],
				collection: "projects",
				header: ["title", "summary", "client", "year", "terms:tag", "url", "featured_image"],
				page: ["content", "gallery"],
				panel: ["featured"],
			},
		])(
			"$templates.0 declares the header its entry page shows",
			async ({ templates, collection, header, page, panel }) => {
				for (const template of templates) {
					const seed = JSON.parse(
						readFileSync(resolve(TEMPLATES, template, "seed/seed.json"), "utf8"),
					) as SeedFile;
					expect(validateSeed(seed), template).toMatchObject({ errors: [], warnings: [] });

					const site = await setupTestDatabase();
					try {
						await applySeed(site, seed, { includeContent: false });
						expect(await resolvedLayout(site, collection), template).toMatchObject({
							header,
							page,
							panel,
						});
					} finally {
						await teardownTestDatabase(site);
					}
				}
			},
		);
	});
});
