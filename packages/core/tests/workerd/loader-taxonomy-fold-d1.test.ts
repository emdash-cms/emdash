import { env } from "cloudflare:test";
import { Kysely } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { RawBindingD1Dialect } from "../../../cloudflare/src/db/d1-dialect.js";
import { handleContentCreate } from "../../src/api/index.js";
import { runMigrations } from "../../src/database/migrations/runner.js";
import { TaxonomyRepository } from "../../src/database/repositories/taxonomy.js";
import type { Database } from "../../src/database/types.js";
import { setI18nConfig } from "../../src/i18n/config.js";
import { emdashLoader, FOLDED_TERMS } from "../../src/loader.js";
import { runWithContext } from "../../src/request-context.js";
import { SchemaRegistry } from "../../src/schema/registry.js";
import { resetD1Schema } from "./d1-schema.js";

declare module "cloudflare:test" {
	interface ProvidedEnv {
		DB: D1Database;
	}
}

const COLLECTION = "tax_fold_d1";
const TERM_GROUPS = 30;

let db: Kysely<Database>;
let entryIds: { en: string; fr: string };
const rows = { read: 0 };

function countRows(database: D1Database): D1Database {
	return new Proxy(database, {
		get(target, property) {
			if (property === "prepare") {
				return (query: string) => countStatement(target.prepare(query));
			}
			const value: unknown = Reflect.get(target, property, target);
			return typeof value === "function" ? value.bind(target) : value;
		},
	});
}

function countStatement(statement: D1PreparedStatement): D1PreparedStatement {
	return new Proxy(statement, {
		get(target, property) {
			if (property === "bind") {
				return (...values: unknown[]) => countStatement(target.bind(...values));
			}
			if (property === "all") {
				return async <T>() => {
					const result = await target.all<T>();
					rows.read += result.meta.rows_read;
					return result;
				};
			}
			const value: unknown = Reflect.get(target, property, target);
			return typeof value === "function" ? value.bind(target) : value;
		},
	});
}

beforeAll(async () => {
	setI18nConfig({ defaultLocale: "en", locales: ["en", "fr"] });
	db = new Kysely<Database>({ dialect: new RawBindingD1Dialect({ database: env.DB }) });
	await resetD1Schema(db);
	await runMigrations(db);

	const registry = new SchemaRegistry(db);
	await registry.createCollection({ slug: COLLECTION, label: "Taxonomy fold" });
	await registry.createField(COLLECTION, { slug: "title", label: "Title", type: "string" });
	await db
		.updateTable("_emdash_taxonomy_def_groups")
		.set({ collections: JSON.stringify([COLLECTION]) })
		.where("name", "=", "tag")
		.execute();

	const taxonomies = new TaxonomyRepository(db);
	const groups: string[] = [];
	for (let i = 0; i < TERM_GROUPS; i++) {
		// oxlint-disable-next-line no-await-in-loop -- deterministic fixture setup
		const english = await taxonomies.create({
			name: "tag",
			slug: `tag-${i}`,
			label: `Tag ${i}`,
			locale: "en",
		});
		// oxlint-disable-next-line no-await-in-loop -- deterministic fixture setup
		await taxonomies.create({
			name: "tag",
			slug: `etiquette-${i}`,
			label: `Étiquette ${i}`,
			locale: "fr",
			translationOf: english.id,
		});
		groups.push(english.translationGroup!);
	}

	const english = await handleContentCreate(db, COLLECTION, {
		data: { title: "English" },
		status: "published",
		locale: "en",
		publishedAt: new Date(Date.UTC(2020, 0, 1)).toISOString(),
	});
	if (!english.success) throw new Error(english.error.message);
	const french = await handleContentCreate(db, COLLECTION, {
		data: { title: "Français" },
		status: "published",
		locale: "fr",
		translationOf: english.data.item.id,
		publishedAt: new Date(Date.UTC(2020, 0, 2)).toISOString(),
	});
	if (!french.success) throw new Error(french.error.message);
	entryIds = { en: english.data.item.id, fr: french.data.item.id };
	await taxonomies.attachGroupsToEntry(COLLECTION, entryIds.en, groups);
	await taxonomies.attachGroupsToEntry(COLLECTION, entryIds.fr, groups);
});

afterAll(async () => {
	setI18nConfig(null);
	await db.destroy();
});

async function load(locale: "en" | "fr", idCount = 1) {
	const counted = new Kysely<Database>({
		dialect: new RawBindingD1Dialect({ database: countRows(env.DB) }),
	});
	try {
		rows.read = 0;
		const result = await runWithContext({ db: counted, editMode: false }, () =>
			emdashLoader().loadCollection!({
				filter: {
					type: COLLECTION,
					where: {
						id: [
							entryIds[locale],
							...Array.from({ length: idCount - 1 }, (_, i) => `missing-${i}`),
						],
					},
					locale,
					orderBy: { published_at: "desc" },
				},
			}),
		);
		if (result.error) throw result.error;
		const terms = (Reflect.get(result.entries[0]?.data, FOLDED_TERMS) ?? []) as Array<{
			id: string;
			locale: string;
			translation_group: string;
		}>;
		return {
			entries: result.entries,
			terms,
			rowsRead: rows.read,
		};
	} finally {
		await counted.destroy();
	}
}

describe("folded taxonomy hydration on D1", () => {
	it.each([
		{ name: "without aliases", localeAliases: undefined },
		{ name: "with aliases", localeAliases: { "en-US": "en", "fr-FR": "fr" } },
	])(
		"does not probe the default term for a default-locale entry ($name)",
		async ({ localeAliases }) => {
			setI18nConfig({ defaultLocale: "en", locales: ["en", "fr"], localeAliases });
			// Warm loader caches so the measurements contain only the collection query.
			await load("en");
			await load("fr");

			const english = await load("en");
			const french = await load("fr");

			expect(english.entries).toHaveLength(1);
			expect(french.entries).toHaveLength(1);
			expect(english.terms).toHaveLength(TERM_GROUPS);
			expect(french.terms).toHaveLength(TERM_GROUPS);
			expect(english.terms.every((term) => term.locale === "en")).toBe(true);
			expect(french.terms.every((term) => term.locale === "fr")).toBe(true);
			expect(new Set(english.terms.map((term) => term.translation_group))).toEqual(
				new Set(french.terms.map((term) => term.translation_group)),
			);
			const fullIdList = await load("en", 50);
			expect(fullIdList.terms).toEqual(english.terms);
			expect(fullIdList.entries).toHaveLength(1);
			expect(french.rowsRead - english.rowsRead).toBeGreaterThanOrEqual(TERM_GROUPS);
		},
	);
});
