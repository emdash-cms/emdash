/**
 * `resolveEntry` against a plain model of the addressing rules, over random
 * tables of entries: several slugs across locales, trashed and live rows,
 * non-ULID IDs that equal other rows' slugs, and a slug that has the form of
 * an entry ID. One run has no i18n config; the other has locale aliases and
 * rows stored under alias codes and case variants of a locale.
 */

import { sql } from "kysely";
import { afterEach, beforeEach, expect, it } from "vitest";

import { resolveEntry, type EntryAccess } from "../../../src/content/entry-ref.js";
import { ContentRepository } from "../../../src/database/repositories/content.js";
import { ContentAmbiguousLocaleError } from "../../../src/database/repositories/types.js";
import { setI18nConfig, type I18nConfig } from "../../../src/i18n/config.js";
import {
	describeEachDialect,
	setupForDialectWithCollections,
	teardownForDialect,
	type DialectTestContext,
} from "../../utils/test-db.js";

const ID_SHAPED_SLUG = "01ARZ3NDEKTSV4RRFFQ69G5FAV";
const SLUGS = ["alpha", "beta", "seeded-a", ID_SHAPED_SLUG];
const NON_ULID_IDS = ["seeded-a", "seeded-b", "beta"];
const ROUNDS = 30;
const ENTRY_ID = /^[0-9A-Z]{26}$/;
const AMBIGUOUS = "AMBIGUOUS_LOCALE";

interface Setup {
	name: string;
	config: I18nConfig | null;
	/** Locales rows are stored under. Chosen so binary and locale-aware collation order them alike. */
	stored: string[];
	/** Locales callers pass. */
	requested: Array<string | undefined>;
}

const SETUPS: Setup[] = [
	{
		name: "without an i18n config",
		config: null,
		stored: ["en", "fr", "de"],
		requested: [undefined, "en", "fr", "de"],
	},
	{
		name: "with locale aliases and case variants",
		config: {
			defaultLocale: "en",
			locales: ["en", "fr", "it"],
			localeAliases: { "en-US": "en", "fr-FR": "fr" },
		},
		stored: ["en", "EN", "en-US", "fr", "fr-FR", "it"],
		requested: [undefined, "en", "EN", "en-US", "fr", "fr-FR", "it"],
	},
];

interface Row {
	id: string;
	slug: string;
	locale: string;
	trashed: boolean;
}

/** The locale rules, written out independently of the implementation. */
class LocaleModel {
	constructor(private readonly config: I18nConfig | null) {}

	canonical(locale: string): string {
		const { config } = this;
		if (!config) return locale;
		const lower = locale.toLowerCase();
		const configured = config.locales.find((code) => code.toLowerCase() === lower);
		if (configured) return configured;
		const alias = Object.entries(config.localeAliases ?? {}).find(
			([code]) => code.toLowerCase() === lower,
		);
		if (!alias) return locale;
		return config.locales.find((code) => code.toLowerCase() === alias[1].toLowerCase()) ?? alias[1];
	}

	/** Stored spellings that count as `canonical`, in preference order. */
	candidates(canonical: string): string[] {
		const codes = Object.keys(this.config?.localeAliases ?? {}).filter(
			(code) =>
				this.canonical(code) === canonical && code.toLowerCase() !== canonical.toLowerCase(),
		);
		return [canonical, ...codes];
	}

	defaultLocale(): string {
		return this.canonical(this.config?.defaultLocale ?? "en");
	}
}

function prng(seed: number): () => number {
	let state = seed >>> 0;
	return () => {
		state = (state + 0x6d2b79f5) >>> 0;
		let t = state;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

function pick<T>(random: () => number, values: readonly T[]): T {
	return values[Math.floor(random() * values.length)]!;
}

function compareText(a: string, b: string): number {
	if (a < b) return -1;
	return a > b ? 1 : 0;
}

/** The ID of the row the rules say `identifier` names, `AMBIGUOUS`, or null. */
function expected(
	model: LocaleModel,
	rows: Row[],
	identifier: string,
	options: { locale?: string; access: EntryAccess; includeTrashed: boolean },
): string | null {
	const visible = rows.filter((row) => options.includeTrashed || !row.trashed);
	const byId = visible.find((row) => row.id === identifier);
	if (options.access === "write" && ENTRY_ID.test(identifier)) return byId?.id ?? null;
	if (byId && !options.locale) return byId.id;

	const trashedFirst = (a: Row, b: Row) =>
		options.includeTrashed ? Number(b.trashed) - Number(a.trashed) : 0;
	const slugRows = visible.filter((row) => row.slug === identifier);

	if (options.locale) {
		const candidates = model.candidates(model.canonical(options.locale));
		if (byId && candidates.includes(byId.locale)) return byId.id;
		const rank = (row: Row) =>
			candidates.findIndex((code) => code.toLowerCase() === row.locale.toLowerCase());
		const matches = slugRows
			.filter((row) => candidates.includes(row.locale))
			.toSorted((a, b) => trashedFirst(a, b) || rank(a) - rank(b) || compareText(a.id, b.id));
		return matches[0]?.id ?? byId?.id ?? null;
	}

	const defaults = model.candidates(model.defaultLocale());
	const defaultRank = (row: Row) => {
		const index = defaults.indexOf(row.locale);
		return index === -1 ? defaults.length : index;
	};
	const ordered = slugRows.toSorted(
		(a, b) =>
			trashedFirst(a, b) ||
			defaultRank(a) - defaultRank(b) ||
			compareText(a.locale, b.locale) ||
			compareText(a.id, b.id),
	);

	if (options.access === "write") {
		const trashed = ordered.filter((row) => row.trashed);
		const counted =
			options.includeTrashed && trashed.length > 0
				? trashed
				: ordered.filter((row) => !row.trashed);
		const locales = new Set(counted.map((row) => model.canonical(row.locale)));
		if (locales.size > 1) return AMBIGUOUS;
	}
	return ordered[0]?.id ?? null;
}

for (const setup of SETUPS) {
	describeEachDialect(
		`entry references resolve by the addressing rules ${setup.name}`,
		(dialect) => {
			let ctx: DialectTestContext;
			const model = new LocaleModel(setup.config);

			beforeEach(async () => {
				setI18nConfig(setup.config);
				ctx = await setupForDialectWithCollections(dialect);
			});

			afterEach(async () => {
				setI18nConfig(null);
				await teardownForDialect(ctx);
			});

			it(`agrees with the model over ${ROUNDS} random tables`, async () => {
				const repo = new ContentRepository(ctx.db);

				for (let round = 0; round < ROUNDS; round++) {
					const random = prng(round + 1);
					await sql`DELETE FROM ec_post`.execute(ctx.db);

					const rows: Row[] = [];
					const freeIds = [...NON_ULID_IDS];
					for (const slug of SLUGS) {
						for (const locale of setup.stored) {
							if (random() > 0.4) continue;
							const customId =
								freeIds.length > 0 && random() < 0.25
									? freeIds.splice(Math.floor(random() * freeIds.length), 1)[0]
									: undefined;
							const item = await repo.create({
								type: "post",
								id: customId,
								slug: `fixture-${rows.length}`,
								data: { title: slug },
							});
							const trashed = random() < 0.3;
							// Written directly: the slug may have the form of an entry ID, and the
							// locale may be a case variant that create refuses next to an existing row.
							await sql`
							UPDATE ec_post
							SET slug = ${slug}, locale = ${locale},
								deleted_at = ${trashed ? new Date().toISOString() : null}
							WHERE id = ${item.id}
						`.execute(ctx.db);
							rows.push({ id: item.id, slug, locale, trashed });
						}
					}

					const identifiers = [
						...new Set([...SLUGS, ...NON_ULID_IDS, ...rows.map((row) => row.id)]),
					];
					for (const identifier of identifiers) {
						for (const access of ["read", "write"] as const) {
							for (const includeTrashed of [false, true]) {
								const locale = pick(random, setup.requested);
								const options = { locale, access, includeTrashed };
								const resolved = await resolveEntry(repo, "post", identifier, options).then(
									(item) => item?.id ?? null,
									(error: unknown) => {
										if (error instanceof ContentAmbiguousLocaleError) return AMBIGUOUS;
										throw error;
									},
								);
								expect(
									resolved,
									`round ${round}: ${JSON.stringify({ identifier, ...options, rows })}`,
								).toBe(expected(model, rows, identifier, options));
							}
						}
					}
				}
			});
		},
	);
}
