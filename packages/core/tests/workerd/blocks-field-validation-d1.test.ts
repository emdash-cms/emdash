import { env } from "cloudflare:test";
import { Kysely } from "kysely";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { RawBindingD1Dialect } from "../../../cloudflare/src/db/d1-dialect.js";
import { runMigrations } from "../../src/database/migrations/runner.js";
import type { Database } from "../../src/database/types.js";
import { BlockTypeRegistry } from "../../src/schema/block-type-registry.js";
import { SchemaRegistry } from "../../src/schema/registry.js";
import { resetD1Schema } from "./d1-schema.js";

declare module "cloudflare:test" {
	interface ProvidedEnv {
		DB: D1Database;
	}
}

let db: Kysely<Database>;

beforeAll(() => {
	db = new Kysely<Database>({ dialect: new RawBindingD1Dialect({ database: env.DB }) });
});

beforeEach(async () => {
	await resetD1Schema(db);
	await runMigrations(db);
});

afterAll(async () => {
	await db.destroy();
});

const typeSlugs = (count: number) => Array.from({ length: count }, (_, index) => `block_${index}`);

async function seedBlockTypes(slugs: string[]): Promise<void> {
	const blocks = new BlockTypeRegistry(db);
	for (const slug of slugs) {
		// oxlint-disable-next-line no-await-in-loop -- avoid overlapping block type creation transactions
		await blocks.createBlockType({
			slug,
			label: slug,
			fields: [{ slug: "title", label: "Title", type: "string" }],
		});
	}
}

async function createPages(): Promise<SchemaRegistry> {
	const schema = new SchemaRegistry(db);
	await schema.createCollection({ slug: "pages", label: "Pages" });
	return schema;
}

describe("blocks field validation on D1", () => {
	it("creates a collection field with more than 100 allowed block types", async () => {
		const slugs = typeSlugs(101);
		await seedBlockTypes(slugs);
		const schema = await createPages();

		const field = await schema.createField("pages", {
			slug: "layout",
			label: "Layout",
			type: "blocks",
			validation: { allowedTypes: slugs },
		});

		expect(field.validation?.allowedTypes).toEqual(slugs);
		expect(field.validation?.retiredTypes).toEqual([]);
	});

	it("handles more than 100 combined allowed and retired types while retiring and reallowing", async () => {
		const slugs = typeSlugs(101);
		await seedBlockTypes(slugs);
		const schema = await createPages();
		await schema.createField("pages", {
			slug: "layout",
			label: "Layout",
			type: "blocks",
			validation: { allowedTypes: slugs.slice(0, 2), retiredTypes: slugs.slice(2) },
		});

		const retired = await schema.updateField("pages", "layout", {
			validation: { allowedTypes: [slugs[0]!] },
		});
		expect(retired.validation?.allowedTypes).toEqual([slugs[0]!]);
		expect(retired.validation?.retiredTypes).toEqual([...slugs.slice(2), slugs[1]!]);

		const restored = await schema.updateField("pages", "layout", {
			validation: { allowedTypes: slugs, retiredTypes: [] },
		});
		expect(restored.validation?.allowedTypes).toEqual(slugs);
		expect(restored.validation?.retiredTypes).toEqual([]);
	});

	it("reports a missing block type after the first lookup batch", async () => {
		const slugs = typeSlugs(101);
		await seedBlockTypes(slugs);
		const schema = await createPages();

		await expect(
			schema.createField("pages", {
				slug: "layout",
				label: "Layout",
				type: "blocks",
				validation: { allowedTypes: [...slugs, "missing_block"] },
			}),
		).rejects.toMatchObject({ code: "BLOCK_TYPE_NOT_FOUND" });
	});

	it("reports a missing active version after the first version lookup batch", async () => {
		const slugs = typeSlugs(101);
		await seedBlockTypes(slugs);
		const schema = await createPages();
		await db
			.updateTable("_emdash_block_types")
			.set({ current_version: 2 })
			.where("slug", "=", slugs[100]!)
			.execute();

		await expect(
			schema.createField("pages", {
				slug: "layout",
				label: "Layout",
				type: "blocks",
				validation: { allowedTypes: slugs },
			}),
		).rejects.toMatchObject({ code: "BLOCK_TYPE_VERSION_CONFLICT" });
	});
});
