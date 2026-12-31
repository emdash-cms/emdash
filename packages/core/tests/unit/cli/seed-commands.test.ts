/**
 * Tests for CLI seed commands
 */

import { mkdtemp, rm, writeFile, mkdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { runCommand } from "citty";
import { consola } from "consola";
import { sql } from "kysely";
import { describe, it, expect, beforeEach, afterEach, beforeAll, afterAll, vi } from "vitest";

import { exportSeed } from "../../../src/cli/commands/export-seed.js";
import { seedCommand } from "../../../src/cli/commands/seed.js";
import { createDatabase } from "../../../src/database/connection.js";
import { runMigrations } from "../../../src/database/migrations/runner.js";
import { ContentRepository } from "../../../src/database/repositories/content.js";
import { SchemaRegistry } from "../../../src/schema/registry.js";
import { applySeed } from "../../../src/seed/apply.js";
import { AUTO_SEED_COMPLETE_OPTION } from "../../../src/seed/ownership.js";
import type { SeedFile } from "../../../src/seed/types.js";
import { validateSeed } from "../../../src/seed/validate.js";

describe("CLI Seed Commands", () => {
	let tempDir: string;

	beforeEach(async () => {
		tempDir = await mkdtemp(join(tmpdir(), "emdash-cli-test-"));
	});

	afterEach(async () => {
		await rm(tempDir, { recursive: true, force: true });
	});

	describe("seed file resolution", () => {
		it("should resolve .emdash/seed.json by convention", async () => {
			// Create convention seed file
			const emdashDir = join(tempDir, ".emdash");
			await mkdir(emdashDir);
			const seedPath = join(emdashDir, "seed.json");

			const seed: SeedFile = {
				version: "1",
				settings: { title: "Convention Seed" },
			};
			await writeFile(seedPath, JSON.stringify(seed));

			// Read it back
			const content = await readFile(seedPath, "utf-8");
			const parsed = JSON.parse(content);
			expect(parsed.settings.title).toBe("Convention Seed");
		});

		it("should resolve seed from package.json emdash.seed", async () => {
			// Create seed file in custom location
			const customDir = join(tempDir, "custom");
			await mkdir(customDir);
			const seedPath = join(customDir, "my-seed.json");

			const seed: SeedFile = {
				version: "1",
				settings: { title: "Package.json Seed" },
			};
			await writeFile(seedPath, JSON.stringify(seed));

			// Create package.json referencing it
			const pkg = {
				name: "test-project",
				emdash: {
					seed: "custom/my-seed.json",
				},
			};
			await writeFile(join(tempDir, "package.json"), JSON.stringify(pkg));

			// Verify the referenced path works
			const content = await readFile(seedPath, "utf-8");
			const parsed = JSON.parse(content);
			expect(parsed.settings.title).toBe("Package.json Seed");
		});
	});

	describe("seed validation", () => {
		it("should validate a valid seed file", () => {
			const seed: SeedFile = {
				version: "1",
				settings: { title: "Test Site" },
				collections: [
					{
						slug: "posts",
						label: "Posts",
						fields: [{ slug: "title", label: "Title", type: "string", required: true }],
					},
				],
			};

			const result = validateSeed(seed);
			expect(result.valid).toBe(true);
			expect(result.errors).toHaveLength(0);
		});

		it("should reject invalid seed version", () => {
			const seed = {
				version: "999",
				settings: {},
			};

			const result = validateSeed(seed);
			expect(result.valid).toBe(false);
			expect(result.errors.some((e) => e.includes("version"))).toBe(true);
		});

		it("should reject seed with invalid collection", () => {
			const seed: SeedFile = {
				version: "1",
				collections: [
					{
						slug: "", // Invalid: empty slug
						label: "Posts",
						fields: [],
					},
				],
			};

			const result = validateSeed(seed);
			expect(result.valid).toBe(false);
		});
	});

	describe("seed application", () => {
		it("should apply settings from seed", async () => {
			const dbPath = join(tempDir, "test.db");
			const db = createDatabase({ url: `file:${dbPath}` });

			try {
				await runMigrations(db);

				const seed: SeedFile = {
					version: "1",
					settings: {
						title: "My Test Site",
						tagline: "A test site for testing",
					},
				};

				const result = await applySeed(db, seed, {});

				expect(result.settings.applied).toBe(2);
			} finally {
				await db.destroy();
			}
		});

		it("should apply collections from seed", async () => {
			const dbPath = join(tempDir, "test.db");
			const db = createDatabase({ url: `file:${dbPath}` });

			try {
				await runMigrations(db);

				const seed: SeedFile = {
					version: "1",
					collections: [
						{
							slug: "articles",
							label: "Articles",
							labelSingular: "Article",
							fields: [
								{
									slug: "title",
									label: "Title",
									type: "string",
									required: true,
								},
								{ slug: "body", label: "Body", type: "portableText" },
							],
						},
					],
				};

				const result = await applySeed(db, seed, {});

				expect(result.collections.created).toBe(1);
				expect(result.fields.created).toBe(2);
			} finally {
				await db.destroy();
			}
		});

		it("should be idempotent (skip existing)", async () => {
			const dbPath = join(tempDir, "test.db");
			const db = createDatabase({ url: `file:${dbPath}` });

			try {
				await runMigrations(db);

				const seed: SeedFile = {
					version: "1",
					collections: [
						{
							slug: "pages",
							label: "Pages",
							fields: [{ slug: "title", label: "Title", type: "string" }],
						},
					],
				};

				// First apply
				const result1 = await applySeed(db, seed, {});
				expect(result1.collections.created).toBe(1);
				expect(result1.collections.skipped).toBe(0);

				// Second apply - should skip
				const result2 = await applySeed(db, seed, {});
				expect(result2.collections.created).toBe(0);
				expect(result2.collections.skipped).toBe(1);
			} finally {
				await db.destroy();
			}
		});
	});

	describe("emdash seed", () => {
		const seed: SeedFile = {
			version: "1",
			collections: [
				{
					slug: "posts",
					label: "Posts",
					fields: [{ slug: "title", label: "Title", type: "string" }],
				},
			],
			taxonomies: [
				{
					name: "topic",
					label: "Topics",
					hierarchical: false,
					collections: ["posts"],
					terms: [{ slug: "news", label: "News" }],
				},
			],
			bylines: [{ id: "byline-1", slug: "ada", displayName: "Ada" }],
			content: {
				posts: [{ id: "post-1", slug: "hello", status: "published", data: { title: "Hello" } }],
			},
		};

		let consolaLevel: number;

		beforeAll(() => {
			consolaLevel = consola.level;
			consola.level = -999;
		});

		afterAll(() => {
			consola.level = consolaLevel;
		});

		async function seedAndCount(...flags: string[]) {
			const seedPath = join(tempDir, "seed.json");
			await writeFile(seedPath, JSON.stringify(seed));
			await runCommand(seedCommand, {
				rawArgs: [seedPath, "--cwd", tempDir, "--database", "seed.db", ...flags],
			});

			const db = createDatabase({ url: `file:${join(tempDir, "seed.db")}` });
			try {
				const count = async (table: string) => {
					const query = sql<{ n: number }>`SELECT COUNT(*) AS n FROM ${sql.ref(table)}`;
					const { rows } = await query.execute(db);
					return rows[0]?.n;
				};
				const ownership = await db
					.selectFrom("options")
					.select("value")
					.where("name", "=", AUTO_SEED_COMPLETE_OPTION)
					.executeTakeFirst();
				return {
					collections: await count("_emdash_collections"),
					posts: await count("ec_posts"),
					bylines: await count("_emdash_bylines"),
					terms: await count("taxonomies"),
					seedComplete: ownership?.value === "true",
				};
			} finally {
				await db.destroy();
			}
		}

		it("applies sample content by default", async () => {
			expect(await seedAndCount()).toMatchObject({
				posts: 1,
				bylines: 1,
				terms: 1,
				seedComplete: true,
			});
		});

		it("skips sample content with --no-content", async () => {
			expect(await seedAndCount("--no-content")).toEqual({
				collections: 1,
				posts: 0,
				bylines: 0,
				terms: 0,
				seedComplete: true,
			});
		});

		it("validates structure without checking excluded content", async () => {
			const input = structuredClone(seed);
			input.content!.posts![0]!.data.title = 123;
			const seedPath = join(tempDir, "excluded-content.json");
			const dbPath = join(tempDir, "excluded-content.db");
			await writeFile(seedPath, JSON.stringify(input));
			await runCommand(seedCommand, {
				rawArgs: [seedPath, "--cwd", tempDir, "--database", dbPath, "--validate", "--no-content"],
			});
			await expect(readFile(dbPath)).rejects.toMatchObject({ code: "ENOENT" });
		});

		it("does not claim ownership or apply schema when content validation fails", async () => {
			const dbPath = join(tempDir, "invalid.db");
			const seedPath = join(tempDir, "invalid-seed.json");
			await writeFile(
				seedPath,
				JSON.stringify({
					version: "1",
					settings: { title: "must not write" },
					collections: [
						{
							slug: "items",
							label: "Items",
							fields: [
								{
									slug: "year",
									label: "Year",
									type: "integer",
									validation: { min: 2000 },
								},
							],
						},
					],
					content: { items: [{ id: "item-1", slug: "item-1", data: { year: 1900 } }] },
				}),
			);

			const exit = vi.spyOn(process, "exit").mockImplementation((code): never => {
				throw new Error(`process.exit(${code})`);
			});
			try {
				await expect(
					runCommand(seedCommand, {
						rawArgs: [seedPath, "--cwd", tempDir, "--database", dbPath],
					}),
				).rejects.toThrow("process.exit(1)");
			} finally {
				exit.mockRestore();
			}

			const db = createDatabase({ url: `file:${dbPath}` });
			try {
				expect(
					await db
						.selectFrom("options")
						.select("value")
						.where("name", "=", AUTO_SEED_COMPLETE_OPTION)
						.executeTakeFirst(),
				).toBeUndefined();
				expect(await db.selectFrom("_emdash_collections").selectAll().execute()).toEqual([]);
				expect(
					await db.selectFrom("options").where("name", "=", "site:title").selectAll().execute(),
				).toEqual([]);
			} finally {
				await db.destroy();
			}
		});

		it("warns about media the content was created without", async () => {
			const seedPath = join(tempDir, "seed.json");
			await writeFile(
				seedPath,
				JSON.stringify({
					version: "1",
					collections: [
						{
							slug: "posts",
							label: "Posts",
							fields: [{ slug: "featured_image", label: "Featured image", type: "image" }],
						},
					],
					content: {
						posts: [
							{
								id: "post-1",
								slug: "hello",
								status: "published",
								data: { featured_image: { $media: { file: "missing.jpg" } } },
							},
						],
					},
				}),
			);
			const warn = vi.spyOn(consola, "warn").mockImplementation(() => {});

			try {
				await runCommand(seedCommand, {
					rawArgs: [seedPath, "--cwd", tempDir, "--database", "missing-media.db"],
				});

				expect(warn).toHaveBeenCalledWith(expect.stringContaining("1 of the skipped media"));
			} finally {
				warn.mockRestore();
			}
		});

		it("resolves local media relative to the seed file", async () => {
			const seedDir = join(tempDir, "nested", "migration");
			const assetDir = join(seedDir, "assets");
			const uploadsDir = join(tempDir, "uploads");
			await mkdir(assetDir, { recursive: true });
			const asset = Buffer.from("local migration image");
			await writeFile(join(assetDir, "photo.jpg"), asset);
			const seedPath = join(seedDir, "seed.json");
			await writeFile(
				seedPath,
				JSON.stringify({
					version: "1",
					collections: [
						{
							slug: "posts",
							label: "Posts",
							fields: [{ slug: "featured_image", label: "Featured image", type: "image" }],
						},
					],
					content: {
						posts: [
							{
								id: "local-image-id",
								slug: "local-image",
								status: "published",
								data: {
									featured_image: { $media: { file: "assets/photo.jpg", alt: "Local photo" } },
								},
							},
						],
					},
				}),
			);

			await runCommand(seedCommand, {
				rawArgs: [
					seedPath,
					"--cwd",
					tempDir,
					"--database",
					"local-media.db",
					"--uploads-dir",
					uploadsDir,
				],
			});

			const db = createDatabase({ url: `file:${join(tempDir, "local-media.db")}` });
			try {
				const post = await new ContentRepository(db).findBySlug("posts", "local-image");
				const media = post?.data.featured_image as {
					provider: string;
					filename: string;
					alt: string;
					meta: { storageKey: string };
				};
				expect(media).toMatchObject({
					provider: "local",
					filename: "photo.jpg",
					alt: "Local photo",
				});
				expect(await readFile(join(uploadsDir, media.meta.storageKey))).toEqual(asset);
			} finally {
				await db.destroy();
			}
		});
	});

	describe("export-seed output", () => {
		it("preserves slugless content in a non-routable collection", async () => {
			const dbPath = join(tempDir, "slugless-content.db");
			const db = createDatabase({ url: `file:${dbPath}` });

			try {
				await runMigrations(db);
				const registry = new SchemaRegistry(db);
				await registry.createCollection({ slug: "blocks", label: "Blocks", routable: false });
				await registry.createField("blocks", { slug: "title", label: "Title", type: "string" });
				await new ContentRepository(db).create({
					type: "blocks",
					slug: null,
					status: "published",
					data: { title: "Hero" },
				});

				const exported = await exportSeed(db, "blocks");
				const entry = exported.content?.blocks?.[0];
				expect(entry?.slug).toBeUndefined();
				expect(validateSeed(exported)).toMatchObject({ valid: true, errors: [] });
			} finally {
				await db.destroy();
			}
		});

		it("falls back for unusable routable slugs while preserving a zero slug", async () => {
			const dbPath = join(tempDir, "legacy-routable-content.db");
			const db = createDatabase({ url: `file:${dbPath}` });

			try {
				await runMigrations(db);
				const registry = new SchemaRegistry(db);
				await registry.createCollection({ slug: "posts", label: "Posts" });
				await registry.createField("posts", { slug: "title", label: "Title", type: "string" });
				const contentRepo = new ContentRepository(db);
				const whitespace = await contentRepo.create({
					type: "posts",
					slug: "   ",
					status: "published",
					data: { title: "Legacy" },
				});
				await contentRepo.create({
					type: "posts",
					slug: "0",
					status: "published",
					data: { title: "Zero" },
				});

				const exported = await exportSeed(db, "posts");
				const slugs = exported.content?.posts?.map((entry) => entry.slug);
				expect(slugs).toContain(whitespace.id);
				expect(slugs).toContain("0");
				expect(validateSeed(exported)).toMatchObject({ valid: true, errors: [] });
			} finally {
				await db.destroy();
			}
		});

		it("preserves a non-routable collection", async () => {
			const dbPath = join(tempDir, "routable.db");
			const db = createDatabase({ url: `file:${dbPath}` });

			try {
				await runMigrations(db);
				await applySeed(db, {
					version: "1",
					collections: [
						{
							slug: "blocks",
							label: "Blocks",
							routable: false,
							fields: [{ slug: "title", label: "Title", type: "string" }],
						},
					],
				});

				const exported = await exportSeed(db);
				expect(exported.collections?.[0]?.routable).toBe(false);
				expect(validateSeed(exported)).toMatchObject({ valid: true, errors: [] });
			} finally {
				await db.destroy();
			}
		});

		it("preserves collection list columns through apply and export", async () => {
			const dbPath = join(tempDir, "admin-config.db");
			const db = createDatabase({ url: `file:${dbPath}` });

			try {
				await runMigrations(db);
				await applySeed(db, {
					version: "1",
					collections: [
						{
							slug: "tickets",
							label: "Tickets",
							admin: { listColumns: ["ticket_number", "priority"] },
							fields: [
								{ slug: "ticket_number", label: "Ticket number", type: "string" },
								{ slug: "priority", label: "Priority", type: "select" },
							],
						},
					],
				});

				const exported = await exportSeed(db);
				const tickets = exported.collections?.find((collection) => collection.slug === "tickets");

				expect(tickets?.admin).toEqual({
					listColumns: ["ticket_number", "priority"],
				});
				expect(validateSeed(exported)).toMatchObject({ valid: true, errors: [] });
			} finally {
				await db.destroy();
			}
		});

		it("should produce valid seed from exported data", async () => {
			const dbPath = join(tempDir, "test.db");
			const db = createDatabase({ url: `file:${dbPath}` });

			try {
				await runMigrations(db);

				// Apply a seed first
				const inputSeed: SeedFile = {
					version: "1",
					settings: { title: "Export Test" },
					collections: [
						{
							slug: "docs",
							label: "Documentation",
							fields: [
								{ slug: "title", label: "Title", type: "string" },
								{ slug: "content", label: "Content", type: "portableText" },
							],
						},
					],
				};

				await applySeed(db, inputSeed, {});

				// Now export (simulating what export-seed does)
				// For this test, we just verify the input seed validates
				const validation = validateSeed(inputSeed);
				expect(validation.valid).toBe(true);
			} finally {
				await db.destroy();
			}
		});
	});

	describe("content export with $media", () => {
		it("should handle content without media gracefully", async () => {
			const dbPath = join(tempDir, "test.db");
			const db = createDatabase({ url: `file:${dbPath}` });

			try {
				await runMigrations(db);

				const seed: SeedFile = {
					version: "1",
					collections: [
						{
							slug: "posts",
							label: "Posts",
							fields: [{ slug: "title", label: "Title", type: "string" }],
						},
					],
					content: {
						posts: [
							{
								id: "post-1",
								slug: "hello-world",
								status: "published",
								data: { title: "Hello World" },
							},
						],
					},
				};

				const result = await applySeed(db, seed, { includeContent: true });

				expect(result.collections.created).toBe(1);
				expect(result.content.created).toBe(1);
			} finally {
				await db.destroy();
			}
		});
	});
});
