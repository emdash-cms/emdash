import { env } from "cloudflare:test";
import { Kysely, sql } from "kysely";
import { expect, it } from "vitest";

import { RawBindingD1Dialect } from "../../../cloudflare/src/db/d1-dialect.js";
import { POST, rewriteUrls } from "../../src/astro/routes/api/import/wordpress/rewrite-urls.js";
import { runMigrations } from "../../src/database/migrations/runner.js";
import { MediaRepository } from "../../src/database/repositories/media.js";
import type { Database } from "../../src/database/types.js";
import {
	readCreatedEntries,
	signCreatedEntries,
} from "../../src/import/wordpress-rewrite-scope.js";
import { SchemaRegistry } from "../../src/schema/registry.js";

declare module "cloudflare:test" {
	interface ProvidedEnv {
		DB: D1Database;
	}
}

it("binds media hydration to the import batch on D1", async () => {
	const db = new Kysely<Database>({ dialect: new RawBindingD1Dialect({ database: env.DB }) });
	const batchA = "11111111-1111-4111-8111-111111111111";
	const batchB = "22222222-2222-4222-8222-222222222222";
	const sourceUrl = "https://wordpress.example/d1-photo.jpg";
	const localUrl = "/_emdash/api/media/file/d1/photo.jpg";
	try {
		await runMigrations(db);
		const collection = "scoped_images";
		const registry = new SchemaRegistry(db);
		await registry.createCollection({ slug: collection, label: "Images" });
		await registry.createField(collection, { slug: "hero", label: "Hero", type: "image" });
		await registry.createField(collection, {
			slug: "featured_image",
			label: "Featured image",
			type: "image",
		});
		const media = await new MediaRepository(db).create({
			filename: "photo.jpg",
			mimeType: "image/jpeg",
			storageKey: "d1/photo.jpg",
			width: 64,
			height: 32,
		});
		const hero = { provider: "external", id: "", src: sourceUrl };
		await sql`INSERT INTO ec_scoped_images (id, slug, version, hero)
			VALUES ('a', 'a', 1, ${JSON.stringify(hero)})`.execute(db);

		await sql`INSERT INTO ec_scoped_images (id,slug,version,featured_image)
VALUES ('b','b',1,NULL),('c','c',2,NULL),('d','d',1,${JSON.stringify({ provider: "local", id: "chosen" })})`.execute(
			db,
		);
		const tokens = await signCreatedEntries(
			db,
			"importer",
			new Map([
				["scoped_images:a", 1],
				["scoped_images:b", 1],
				["scoped_images:c", 1],
				["scoped_images:d", 1],
			]),
			batchA,
			new Map([
				["scoped_images:b", "20"],
				["scoped_images:c", "20"],
				["scoped_images:d", "20"],
			]),
		);
		const rewrite = (rewriteBatchId: string, rewriteTokens: string[]) => {
			const context = {
				request: new Request("http://localhost/_emdash/api/import/wordpress/rewrite-urls", {
					method: "POST",
					headers: { "Content-Type": "application/json", "X-EmDash-Request": "1" },
					body: JSON.stringify({
						urlMap: { [sourceUrl]: localUrl },
						attachmentSources: { "20": sourceUrl },
						metadataOnly: true,
						rewriteTokens,
						rewriteBatchId,
					}),
				}),
				locals: { emdash: { db }, user: { id: "importer", role: 50 } },
			};
			// eslint-disable-next-line typescript/no-unsafe-type-assertion -- only the request and locals are used by the route
			return POST(context as unknown as Parameters<typeof POST>[0]);
		};

		const wrongBatchResponse = await rewrite(batchB, tokens);
		expect(wrongBatchResponse.status).toBe(200);
		expect((await wrongBatchResponse.json()).data).toMatchObject({
			updated: 0,
			errors: [expect.anything()],
		});
		const unchanged = await sql<{
			hero: string;
		}>`SELECT hero FROM ec_scoped_images WHERE id = 'a'`.execute(db);
		expect(JSON.parse(unchanged.rows[0].hero)).toEqual(hero);

		const response = await rewrite(batchA, tokens);
		expect(response.status).toBe(200);
		const result = (await response.json()).data;
		expect(result).toMatchObject({ updated: 2, errors: [{ id: "c" }] });
		const thumbnails = await sql<{
			featured_image: string | null;
			version: number;
		}>`SELECT featured_image,version FROM ec_scoped_images ORDER BY id`.execute(db);
		expect(
			thumbnails.rows.map((row) => (row.featured_image ? JSON.parse(row.featured_image).id : null)),
		).toEqual([null, media.id, null, "chosen"]);
		expect(thumbnails.rows.map((row) => row.version)).toEqual([2, 2, 2, 1]);
		const row = await sql<{ hero: string; version: number }>`
			SELECT hero, version FROM ec_scoped_images WHERE id = 'a'
		`.execute(db);
		expect(JSON.parse(row.rows[0].hero)).toMatchObject({
			provider: "local",
			id: media.id,
			width: 64,
			height: 32,
		});
		expect(row.rows[0].version).toBe(2);
		const returned = await readCreatedEntries(db, "importer", result.rewriteTokens, batchA);
		expect(returned.pendingThumbnails.has("scoped_images:b")).toBe(false);
		expect(returned.entries.get("scoped_images:a")).toBe(2);
		expect((await readCreatedEntries(db, "importer", result.rewriteTokens, batchB)).rejected).toBe(
			1,
		);
	} finally {
		await db.destroy();
	}
});

it.each([false, true])(
	"counts committed D1 rewrites and reports concurrent saves (scoped=%s)",
	async (scoped) => {
		const db = new Kysely<Database>({ dialect: new RawBindingD1Dialect({ database: env.DB }) });
		try {
			await runMigrations(db);
			const collection = scoped ? "scoped_posts" : "posts";
			const table = `ec_${collection}`;
			const registry = new SchemaRegistry(db);
			await registry.createCollection({ slug: collection, label: "Posts" });
			await registry.createField(collection, { slug: "excerpt", label: "Excerpt", type: "text" });
			const source = "https://wordpress.example/photo.jpg";
			await sql`INSERT INTO ${sql.ref(table)} (id,slug,excerpt) VALUES ('a','a',${source}), ('b','b',${source})`.execute(
				db,
			);
			const importedEntries = scoped
				? new Map([
						[`${collection}:a`, 1],
						[`${collection}:b`, 1],
					])
				: undefined;
			const result = await rewriteUrls(
				db,
				{ [source]: "/photo.jpg" },
				{ collections: [collection], importedEntries },
				async () => {
					await sql`UPDATE ${sql.ref(table)} SET excerpt='editor text',version=version+1 WHERE id='b'`.execute(
						db,
					);
					return true;
				},
			);
			expect(result).toEqual({
				updated: 1,
				urlsRewritten: 1,
				byCollection: { [collection]: 1 },
				errors: [expect.objectContaining({ id: "b", error: expect.stringContaining("changed") })],
			});
			if (importedEntries) expect(importedEntries).toEqual(new Map([[`${collection}:a`, 2]]));
			const { rows } = await sql`SELECT excerpt FROM ${sql.ref(table)} ORDER BY id`.execute(db);
			expect(rows).toEqual([{ excerpt: "/photo.jpg" }, { excerpt: "editor text" }]);
		} finally {
			await db.destroy();
		}
	},
);
