import type { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { validateContentData } from "../../../src/api/handlers/validation.js";
import { ContentRepository } from "../../../src/database/repositories/content.js";
import type { Database } from "../../../src/database/types.js";
import { applySeed } from "../../../src/seed/apply.js";
import type { SeedFile } from "../../../src/seed/types.js";
import { validateSeed } from "../../../src/seed/validate.js";
import { setupTestDatabase, teardownTestDatabase } from "../../utils/test-db.js";

const collection = {
	slug: "items",
	label: "Items",
	fields: [
		{
			slug: "year",
			label: "Year",
			type: "integer" as const,
			required: true,
			validation: { min: 2000, max: 2100 },
		},
		{ slug: "price", label: "Price", type: "number" as const, validation: { min: 0 } },
		{
			slug: "region",
			label: "Region",
			type: "select" as const,
			validation: { options: ["north", "south"] },
		},
		{ slug: "title", label: "Title", type: "string" as const },
		{ slug: "required_text", label: "Required text", type: "string" as const, required: true },
		{
			slug: "rows",
			label: "Rows",
			type: "repeater" as const,
			validation: {
				subFields: [
					{ slug: "name", label: "Name", type: "string" as const, required: true },
					{ slug: "count", label: "Count", type: "integer" as const },
				],
			},
		},
	],
};

function seed(
	data: Record<string, unknown>,
	entries = [{ id: "item-1", slug: "item-1", data }],
	seedCollection = collection,
): SeedFile {
	return { version: "1", collections: [seedCollection], content: { items: entries } } as SeedFile;
}

function errorsFor(data: Record<string, unknown>): string[] {
	return validateSeed(seed(data)).errors;
}

function expectPath(errors: string[], path: string): void {
	expect(errors.some((error) => error.includes(path))).toBe(true);
}

describe("seed content field validation", () => {
	it("rejects the reported invalid values with content data paths", () => {
		const result = validateSeed(seed({ year: 1900, price: -1, region: "west" }));

		expect(result.valid).toBe(false);
		expectPath(result.errors, "content.items[0].data.year");
		expectPath(result.errors, "content.items[0].data.price");
		expectPath(result.errors, "content.items[0].data.region");
	});

	it.each([
		["required field missing", { price: 1, region: "north" }, "year"],
		[
			"required string is empty",
			{ year: 2000, required_text: "", region: "north" },
			"required_text",
		],
		["wrong type", { year: "2000", region: "north" }, "year"],
		["fractional integer", { year: 2000.5, region: "north" }, "year"],
		["value above max", { year: 2101, region: "north" }, "year"],
		["unknown field", { year: 2000, unexpected: true }, "unexpected"],
		[
			"invalid nested repeater value",
			{ year: 2000, rows: [{ name: "ok", count: 1.5 }] },
			"rows.0.count",
		],
		["missing nested repeater required value", { year: 2000, rows: [{ count: 1 }] }, "rows.0.name"],
	] as const)("rejects %s", (_name, data, path) => {
		const errors = errorsFor(data);
		expectPath(errors, `content.items[0].data.${path}`);
	});

	it("accepts valid values, optional nulls, repeater rows, and defaults", () => {
		const withDefault = {
			...collection,
			fields: [
				...collection.fields,
				{
					slug: "with_default",
					label: "With default",
					type: "string" as const,
					required: true,
					defaultValue: "default",
				},
			],
		};
		const result = validateSeed({
			version: "1",
			collections: [withDefault],
			content: {
				items: [
					{
						id: "item-1",
						slug: "item-1",
						data: {
							year: 2000,
							required_text: "present",
							price: null,
							region: null,
							rows: [{ name: "ok" }],
						},
					},
				],
			},
		});

		expect(result).toMatchObject({ valid: true, errors: [] });
	});

	it("accepts valid datetime and nested $media values without mutating the seed", () => {
		const input = {
			version: "1",
			settings: { timezone: "Asia/Tokyo" },
			collections: [
				{
					slug: "events",
					label: "Events",
					fields: [
						{ slug: "starts_at", label: "Starts at", type: "datetime" as const },
						{
							slug: "rows",
							label: "Rows",
							type: "repeater" as const,
							validation: {
								subFields: [{ slug: "photo", label: "Photo", type: "image" as const }],
							},
						},
					],
				},
			],
			content: {
				events: [
					{
						id: "event-1",
						slug: "event-1",
						data: {
							starts_at: "2026-03-01T09:00",
							rows: [{ photo: { $media: { url: "https://example.com/photo.jpg" } } }],
						},
					},
				],
			},
		} satisfies SeedFile;
		const original = structuredClone(input);

		expect(validateSeed(input)).toMatchObject({ valid: true, errors: [] });
		expect(input).toEqual(original);
	});

	it("accepts valid $media syntax and relation-backed reference arrays", () => {
		const result = validateSeed({
			version: "1",
			collections: [
				{
					slug: "items",
					label: "Items",
					fields: [
						{ slug: "photo", label: "Photo", type: "image" as const },
						{
							slug: "authors",
							label: "Authors",
							type: "reference" as const,
							validation: { multiple: true, relation: "item_authors" },
						},
					],
				},
				{ slug: "authors", label: "Authors", fields: [] },
			],
			relations: [
				{
					slug: "item_authors",
					parentCollection: "items",
					childCollection: "authors",
					parentLabel: "Items",
					childLabel: "Authors",
				},
			],
			content: {
				items: [
					{
						id: "item-1",
						slug: "item-1",
						data: {
							photo: { $media: { url: "https://example.com/photo.jpg" } },
							authors: ["$ref:author-1"],
						},
					},
				],
			},
		});

		expect(result).toMatchObject({ valid: true, errors: [] });
	});

	describe("applySeed", () => {
		let db: Kysely<Database>;

		beforeEach(async () => {
			db = await setupTestDatabase();
		});

		afterEach(async () => {
			await teardownTestDatabase(db);
		});

		it("validates before writing settings, schema, or content", async () => {
			const optionsBefore = await db.selectFrom("options").selectAll().execute();
			const invalid = { ...seed({ year: 1900 }), settings: { title: "must not write" } };

			await expect(applySeed(db, invalid, { includeContent: true })).rejects.toThrow(
				"content.items[0].data.year",
			);
			expect(await db.selectFrom("options").selectAll().execute()).toEqual(optionsBefore);
			expect(
				await db.selectFrom("options").select("name").where("name", "=", "site:title").execute(),
			).toEqual([]);
			expect(await db.selectFrom("_emdash_collections").selectAll().execute()).toHaveLength(0);
		});

		it("does not write an earlier valid entry when a later entry is invalid", async () => {
			const invalid = seed({ year: 2000, title: "first" }, [
				{
					id: "first",
					slug: "first",
					data: { year: 2000, required_text: "present", title: "first" },
				},
				{ id: "second", slug: "second", data: { year: 1900 } },
			]);

			await expect(applySeed(db, invalid, { includeContent: true })).rejects.toThrow(
				"content.items[1].data.year",
			);
			expect(await db.selectFrom("_emdash_collections").selectAll().execute()).toHaveLength(0);
		});

		it("normalizes external dark variants recursively without mutating the seed", async () => {
			const image = { $media: { url: "https://example.com/dark.jpg", alt: "Dark" } };
			const input = {
				version: "1",
				collections: [
					{
						slug: "gallery",
						label: "Gallery",
						fields: [
							{ slug: "hero", label: "Hero", type: "image" as const },
							{
								slug: "rows",
								label: "Rows",
								type: "repeater" as const,
								validation: {
									subFields: [{ slug: "image", label: "Image", type: "image" as const }],
								},
							},
						],
					},
				],
				content: {
					gallery: [
						{
							id: "gallery-1",
							slug: "gallery-1",
							data: {
								hero: { id: "light-image", darkVariant: image },
								rows: [{ image: { id: "light-image", darkVariant: image } }],
							},
						},
					],
				},
			} satisfies SeedFile;
			const original = structuredClone(input);

			expect(validateSeed(input)).toMatchObject({ valid: true, errors: [] });
			expect(input).toEqual(original);
			await applySeed(db, input, {
				includeContent: true,
				skipMediaDownload: true,
			});

			const saved = await new ContentRepository(db).findBySlug("gallery", "gallery-1");
			const data = saved?.data as Record<string, unknown>;
			const hero = data.hero as Record<string, unknown>;
			const heroDarkVariant = hero.darkVariant as Record<string, unknown>;
			expect(hero).toMatchObject({
				id: "light-image",
				darkVariant: {
					src: "https://example.com/dark.jpg",
					alt: "Dark",
					provider: "external",
				},
			});
			expect(heroDarkVariant.id).toEqual(expect.any(String));
			expect(heroDarkVariant.id).not.toBe("");
			const rowImage = (data.rows as Array<Record<string, unknown>>)[0]?.image as Record<
				string,
				unknown
			>;
			const rowDarkVariant = rowImage.darkVariant as Record<string, unknown>;
			expect(rowImage).toMatchObject({
				id: "light-image",
				darkVariant: { src: "https://example.com/dark.jpg", provider: "external" },
			});
			expect(rowDarkVariant.id).toEqual(expect.any(String));
			expect(input).toEqual(original);
		});

		it("validates content-only seeds against an existing schema", async () => {
			await applySeed(db, { version: "1", collections: [collection] });
			await expect(
				applySeed(
					db,
					{ ...seed({ year: 1900 }), collections: undefined },
					{
						includeContent: true,
					},
				),
			).rejects.toThrow("content.items[0].data.year");
		});

		it("matches API validation issues for invalid seed content", async () => {
			await applySeed(db, { version: "1", collections: [collection] });
			const data = { year: 1900, price: -1, region: "west", required_text: "present" };

			const apiResult = await validateContentData(db, "items", data, { partial: false });
			expect(apiResult.ok).toBe(false);
			if (apiResult.ok) return;

			const seedErrors = validateSeed(seed(data)).errors.map((error) =>
				error.replace("content.items[0].data.", ""),
			);
			expect(
				apiResult.error.details.issues.map((issue) => `${issue.path}: ${issue.message}`),
			).toEqual(seedErrors);
		});

		it("uses database validation when a skipped collection declaration differs", async () => {
			await applySeed(db, { version: "1", collections: [collection] });

			const declaredCollection = {
				...collection,
				fields: collection.fields.map((field) =>
					field.slug === "year" ? { ...field, validation: { min: 1900, max: 2100 } } : field,
				),
			};
			await expect(
				applySeed(
					db,
					seed({ year: 1900, required_text: "present" }, undefined, declaredCollection),
					{
						includeContent: true,
					},
				),
			).rejects.toThrow("content.items[0].data.year");

			const inverseCollection = {
				...collection,
				fields: collection.fields.map((field) =>
					field.slug === "year" ? { ...field, validation: { min: 2050, max: 2100 } } : field,
				),
			};
			await applySeed(
				db,
				{
					version: "1",
					collections: [inverseCollection],
					content: {
						items: [{ id: "valid", slug: "valid", data: { year: 2001, required_text: "present" } }],
					},
				},
				{ includeContent: true },
			);
		});

		it("rejects invalid supplied entries even when skip would leave existing content untouched", async () => {
			await applySeed(db, seed({ year: 2000, required_text: "present" }), { includeContent: true });
			await expect(
				applySeed(db, seed({ year: 1900, required_text: "present" }), {
					includeContent: true,
					onConflict: "skip",
				}),
			).rejects.toThrow("content.items[0].data.year");
			const saved = await new ContentRepository(db).findBySlug("items", "item-1");
			expect(saved?.data.year).toBe(2000);
		});

		it("validates updates against the effective overlaid fields", async () => {
			await applySeed(db, { version: "1", collections: [collection] });
			await applySeed(db, seed({ year: 2000, required_text: "present" }), { includeContent: true });
			const updateCollection = {
				...collection,
				fields: collection.fields
					.filter((field) => field.slug !== "required_text")
					.map((field) =>
						field.slug === "year" ? { ...field, validation: { min: 2050, max: 2100 } } : field,
					),
			};

			await expect(
				applySeed(
					db,
					{
						version: "1",
						collections: [updateCollection],
						content: {
							items: [
								{
									id: "item-1",
									slug: "item-1",
									data: { year: 2001, required_text: "present" },
								},
							],
						},
					},
					{ includeContent: true, onConflict: "update" },
				),
			).rejects.toThrow("content.items[0].data.year");

			await applySeed(
				db,
				{
					version: "1",
					collections: [updateCollection],
					content: {
						items: [{ id: "item-1", slug: "item-1", data: { year: 2050 } }],
					},
				},
				{ includeContent: true, onConflict: "update" },
			);
			let existing = await new ContentRepository(db).findBySlug("items", "item-1");
			expect(existing?.data).toMatchObject({ year: 2050, required_text: "present" });

			await expect(
				applySeed(
					db,
					{
						version: "1",
						collections: [updateCollection],
						content: {
							items: [{ id: "item-1", slug: "item-1", data: { required_text: "" } }],
						},
					},
					{ includeContent: true, onConflict: "update" },
				),
			).rejects.toThrow("content.items[0].data.required_text");

			await expect(
				applySeed(
					db,
					{
						version: "1",
						collections: [updateCollection],
						content: {
							items: [{ id: "new-item", slug: "new-item", data: { year: 2050 } }],
						},
					},
					{ includeContent: true, onConflict: "update" },
				),
			).rejects.toThrow("content.items[0].data.required_text");

			existing = await new ContentRepository(db).findBySlug("items", "item-1");
			expect(existing?.data).toMatchObject({ year: 2050, required_text: "present" });
		});

		it("uses persisted validation and defaults when an update redeclares fields", async () => {
			const initialCollection = {
				...collection,
				fields: collection.fields.map((field) =>
					field.slug === "year" ? { ...field, defaultValue: 2000 } : field,
				),
			};
			await applySeed(db, { version: "1", collections: [initialCollection] });

			const redeclaredCollection = {
				...initialCollection,
				fields: initialCollection.fields.map((field) =>
					field.slug === "year"
						? { ...field, validation: undefined, defaultValue: undefined }
						: field,
				),
			};
			const invalid = {
				version: "1",
				settings: { title: "must not write" },
				collections: [redeclaredCollection],
				content: {
					items: [
						{
							id: "item-1",
							slug: "item-1",
							data: { year: 1900, required_text: "present" },
						},
					],
				},
			} satisfies SeedFile;

			const optionsBefore = await db.selectFrom("options").selectAll().execute();
			await expect(
				applySeed(db, invalid, { includeContent: true, onConflict: "update" }),
			).rejects.toThrow("content.items[0].data.year");
			expect(await db.selectFrom("options").selectAll().execute()).toEqual(optionsBefore);
			expect(
				await db.selectFrom("options").select("name").where("name", "=", "site:title").execute(),
			).toEqual([]);
		});

		it("allows schema-only application without validating or writing content", async () => {
			const invalid = seed({ year: 1900 });

			expect(validateSeed(invalid).valid).toBe(false);
			expect(validateSeed(invalid, { validateContent: false })).toMatchObject({
				valid: true,
				errors: [],
			});

			await applySeed(db, invalid, { includeContent: false });
			expect(await db.selectFrom("_emdash_collections").selectAll().execute()).toHaveLength(1);
			expect(await new ContentRepository(db).findBySlug("items", "item-1")).toBeNull();
		});

		it("rejects an array as content data", () => {
			const invalid = JSON.parse(
				JSON.stringify({
					...seed({ year: 2000, required_text: "present" }),
					content: { items: [{ id: "item-1", slug: "item-1", data: [] }] },
				}),
			);
			const result = validateSeed(invalid);

			expect(result.valid).toBe(false);
			expectPath(result.errors, "content.items[0]: data must be an object");
		});
	});
});
