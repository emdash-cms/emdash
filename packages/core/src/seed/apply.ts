/**
 * Seed engine - applies seed files to database
 *
 * This is the core implementation that bootstraps an EmDash site from a seed file.
 * Apply order is critical for foreign keys and references.
 */

import { imageSize } from "image-size";
import type {
	Compilable,
	Insertable,
	Kysely,
	KyselyPlugin,
	PluginTransformQueryArgs,
	PluginTransformResultArgs,
	QueryResult,
	RootOperationNode,
	UnknownRow,
} from "kysely";
import mime from "mime/lite";
import { ulid } from "ulidx";

import { setReferenceSelection } from "../api/handlers/relations.js";
import { bindReferenceField, createFieldRelation } from "../api/handlers/schema.js";
import { sanitizeGalleryImages } from "../content/converters/gallery.js";
import { sanitizeImageDarkVariant } from "../content/converters/image-dark-variant.js";
import type { DatetimeContextCache } from "../database/content-datetime.js";
import { executeAtomicBatchIfSupported, isPostgres } from "../database/dialect-helpers.js";
import { BylineRepository } from "../database/repositories/byline.js";
import { ContentRepository } from "../database/repositories/content.js";
import { MediaRepository } from "../database/repositories/media.js";
import { OptionsRepository } from "../database/repositories/options.js";
import { RedirectRepository } from "../database/repositories/redirect.js";
import { RevisionRepository } from "../database/repositories/revision.js";
import {
	findTaxonomyStructure,
	saveTaxonomyStructure,
} from "../database/repositories/taxonomy-def.js";
import { TaxonomyRepository } from "../database/repositories/taxonomy.js";
import type { ContentItem } from "../database/repositories/types.js";
import { withTransaction } from "../database/transaction.js";
import type { Database, MenuItemTable, WidgetTable } from "../database/types.js";
import type { MediaValue } from "../fields/types.js";
import { getI18nConfig, getLocaleRank, resolveConfiguredLocale } from "../i18n/config.js";
import { localeMatches, localeOrder } from "../i18n/query.js";
import { ssrfSafeFetch, validateExternalUrl } from "../import/ssrf.js";
import { markContentMediaUsageCollectionStaleSafely } from "../media/usage/content-refresh.js";
import {
	coalesceObjectCacheWrites,
	invalidateMenuObjectCache,
	invalidateWidgetObjectCache,
} from "../object-cache/index.js";
import { isRecord } from "../plugin-utils.js";
import { BlockTypeRegistry } from "../schema/block-type-registry.js";
import { normalizeBlocksData, resolveBlockTypes } from "../schema/block-values.js";
import type { ContentFieldDefinition } from "../schema/content-validation.js";
import { applyEditorLayoutUpdate, type EditorLayoutField } from "../schema/editor-layout.js";
import { SchemaError, SchemaRegistry } from "../schema/registry.js";
import {
	FIELD_TYPE_TO_COLUMN,
	type Collection,
	type CollectionWithFields,
	type Field,
} from "../schema/types.js";
import { FTSManager } from "../search/fts-manager.js";
import { invalidateSiteSettingsCache, setSiteSettings } from "../settings/index.js";
import type { SiteSettings } from "../settings/types.js";
import type { Storage } from "../storage/types.js";
import { chunks, SQL_BATCH_SIZE } from "../utils/chunks.js";
import { computeContentHash } from "../utils/hash.js";
import { seedContentFields, validateSeedContentData } from "./content-validation.js";
import { SeedValidationError } from "./errors.js";
import { claimExplicitSeedOwnership } from "./ownership.js";
import type {
	SeedFile,
	SeedField,
	SeedApplyOptions,
	SeedApplyResult,
	SeedContentEntry,
	SeedCollection,
	SeedRelation,
	SeedTaxonomy,
	SeedTaxonomyTerm,
	SeedMenuItem,
	SeedWidget,
	SeedMediaReference,
	SeedBylineAvatar,
} from "./types.js";

// Each menu item binds 15 columns; six rows stay below D1's 100-parameter limit.
const SEED_MENU_ITEM_INSERT_BATCH_SIZE = 6;
// Widgets bind nine columns; ten rows stay below the same limit.
const SEED_WIDGET_INSERT_BATCH_SIZE = 10;

interface SeedReplacementStatement extends Compilable {
	execute(): Promise<unknown>;
}

async function replaceSeedChildren(
	db: Kysely<Database>,
	parentTable: "_emdash_menus" | "_emdash_widget_areas",
	parentIds: string[],
	buildStatements: (target: Kysely<Database>) => readonly SeedReplacementStatement[],
): Promise<void> {
	if (parentIds.length === 0) return;
	const batched = await executeAtomicBatchIfSupported(db, buildStatements(db));
	if (batched !== null) return;
	await withTransaction(db, async (trx) => {
		if (isPostgres(trx)) {
			await trx
				.selectFrom(parentTable)
				.select("id")
				.where("id", "in", parentIds)
				.orderBy("id")
				.forUpdate()
				.execute();
		}
		for (const statement of buildStatements(trx)) {
			await statement.execute();
		}
	});
}

async function applySiteSettings(
	db: Kysely<Database>,
	settings: Partial<SiteSettings>,
	onConflict: Exclude<SeedApplyOptions["onConflict"], undefined>,
	result: SeedApplyResult,
): Promise<void> {
	const entries = Object.entries(settings).filter(([, value]) => value !== undefined);
	if (entries.length === 0) return;

	if (onConflict === "update") {
		await setSiteSettings(settings, db);
		result.settings.applied += entries.length;
		return;
	}

	const options = new OptionsRepository(db);
	let applied = 0;
	try {
		for (const [key, value] of entries) {
			const write = await options.compareAndSet(`site:${key}`, null, value);
			if (!write.applied && onConflict === "error") {
				throw new Error(`Conflict: site setting "site:${key}" already exists`);
			}
			if (write.applied) applied++;
		}
	} finally {
		if (applied > 0) {
			result.settings.applied += applied;
			invalidateSiteSettingsCache();
		}
	}
}

/**
 * Set a collection's `titleField`, `dateField` and `editorLayout`: a separate
 * write run after the fields exist, so `updateCollection` can validate them. A
 * declared `editorLayout` replaces the whole stored setting. No-op when none is set.
 */
async function applyFieldSettings(
	registry: SchemaRegistry,
	collection: SeedCollection,
): Promise<void> {
	if (
		collection.titleField === undefined &&
		collection.dateField === undefined &&
		collection.editorLayout === undefined
	) {
		return;
	}
	await registry.updateCollection(collection.slug, {
		titleField: collection.titleField,
		dateField: collection.dateField,
		...(collection.editorLayout === undefined
			? {}
			: { editorLayout: collection.editorLayout, replaceEditorLayout: true }),
	});
}

/**
 * Check a declared `editorLayout` against an existing collection as the
 * update will leave it, before the update writes anything. `validateSeed`
 * sees only the seed, but the update keeps the stored `titleField` when the
 * seed omits it, and keeps stored fields and widgets the seed doesn't declare.
 */
async function assertEditorLayoutApplies(
	registry: SchemaRegistry,
	collection: SeedCollection,
	existing: Collection,
): Promise<void> {
	if (collection.editorLayout === undefined) return;
	const declared = new Map(collection.fields.map((field) => [field.slug, field]));
	const stored = await registry.listFields(existing.id);
	const fields: EditorLayoutField[] = stored.map((field) => {
		const seedField = declared.get(field.slug);
		if (!seedField) return field;
		return { slug: field.slug, type: seedField.type, widget: seedField.widget ?? field.widget };
	});
	for (const field of collection.fields) {
		if (!stored.some((storedField) => storedField.slug === field.slug)) fields.push(field);
	}
	const result = applyEditorLayoutUpdate({
		collection: collection.slug,
		stored: undefined,
		update: collection.editorLayout,
		titleField: collection.titleField ?? existing.titleField,
		fields,
	});
	if (!result.ok) throw new SchemaError(result.message, "INVALID_EDITOR_LAYOUT");
}

const FILE_EXTENSION_PATTERN = /\.([a-z0-9]+)(?:\?|$)/i;
const SEED_RELATION_NAME_MAX_ATTEMPTS = 5;
const SEED_RELATION_INSERT_BATCH_SIZE = 10;
import { findTaxonomyStructureSource, validateSeed } from "./validate.js";

/** Pattern to remove file extensions */
const EXTENSION_PATTERN = /\.[^.]+$/;

/** Pattern to remove query parameters */
const QUERY_PARAM_PATTERN = /\?.*$/;

/** Pattern to remove non-alphanumeric characters (except dash and underscore) */
const SANITIZE_PATTERN = /[^a-zA-Z0-9_-]/g;

/** Pattern to collapse multiple hyphens */
const MULTIPLE_HYPHENS_PATTERN = /-+/g;

/** The `category` and `tag` defs that migrations insert on every new database. */
const BUILT_IN_TAXONOMY_DEFS = new Map([
	[
		"taxdef_category",
		{ label: "Categories", label_singular: "Category", hierarchical: 1, collections: '["posts"]' },
	],
	[
		"taxdef_tag",
		{ label: "Tags", label_singular: "Tag", hierarchical: 0, collections: '["posts"]' },
	],
]);

/** Whether `def` is a built-in `category`/`tag` definition still holding its migration defaults. */
function isUntouchedBuiltInTaxonomyDef(def: {
	id: string;
	label: string;
	label_singular: string | null;
	hierarchical: number | null;
	collections: string | null;
}): boolean {
	const builtIn = BUILT_IN_TAXONOMY_DEFS.get(def.id);
	return (
		builtIn !== undefined &&
		def.label === builtIn.label &&
		def.label_singular === builtIn.label_singular &&
		def.hierarchical === builtIn.hierarchical &&
		def.collections === builtIn.collections
	);
}

/**
 * Apply a seed file to the database
 *
 * This function is idempotent - safe to run multiple times.
 *
 * @param db - Kysely database instance
 * @param seed - Seed file to apply
 * @param options - Application options
 * @returns Result summary
 */
export async function applySeed(
	db: Kysely<Database>,
	seed: SeedFile,
	options: SeedApplyOptions = {},
): Promise<SeedApplyResult> {
	const { result } = await coalesceObjectCacheWrites(() =>
		applySeedWrites(db, seed, options, null),
	);
	return result;
}

/** CLI application claims ownership after preflight, before any seed writes. */
export async function applyExplicitSeed(
	db: Kysely<Database>,
	seed: SeedFile,
	options: SeedApplyOptions,
): Promise<SeedApplyResult> {
	const { result } = await coalesceObjectCacheWrites(() =>
		applySeedWrites(db, seed, options, null, () => claimExplicitSeedOwnership(db, seed)),
	);
	return result;
}

/** Per-call limits for `applySeedWithinBudget`. A limit that is left out is not checked. */
export interface SeedApplyBudget {
	queries?: number;
	mediaDownloads?: number;
}

/** How many of a seed's items (taxonomy terms, bylines, content entries) exist after a call. */
export interface SeedApplyProgress {
	done: number;
	total: number;
}

/**
 * Apply a seed over several calls, for a platform that caps the queries or
 * fetches of one request.
 *
 * The limits are thresholds, checked before each taxonomy term, byline and
 * content entry is created and before the phases that follow content. Schema,
 * taxonomy definitions and settings are applied in every call, the item that
 * crosses a threshold finishes, and the phases after content (menus,
 * redirects, widgets, sections) run in one call, so set the limits well below
 * the platform's. A call that stops returns `complete: false`; applying the
 * same seed again continues with the first item not yet created. A call
 * creates at least one item before it stops, so repeated calls finish. A
 * `$media` URL used by entries in different calls is still downloaded each time
 * so its content hash can be computed, but the resulting media row is reused
 * when an existing ready row has the same hash. Requires
 * `onConflict: "skip"`.
 */
export async function applySeedWithinBudget(
	db: Kysely<Database>,
	seed: SeedFile,
	options: SeedApplyOptions,
	limits: SeedApplyBudget,
): Promise<{ result: SeedApplyResult; complete: boolean; progress: SeedApplyProgress }> {
	const budget = new SeedBudget(limits);
	return coalesceObjectCacheWrites(() =>
		applySeedWrites(db.withPlugin(budget), seed, options, budget),
	);
}

/**
 * Counts what a budgeted call spends. As a Kysely plugin it sees every query
 * the call runs, including those inside transactions.
 */
class SeedBudget implements KyselyPlugin {
	#queries = 0;
	#mediaDownloads = 0;

	constructor(private readonly limits: SeedApplyBudget) {}

	transformQuery(args: PluginTransformQueryArgs): RootOperationNode {
		this.#queries++;
		return args.node;
	}

	transformResult(args: PluginTransformResultArgs): Promise<QueryResult<UnknownRow>> {
		return Promise.resolve(args.result);
	}

	countMediaDownload(): void {
		this.#mediaDownloads++;
	}

	isSpent(): boolean {
		const { queries, mediaDownloads } = this.limits;
		return (
			(queries !== undefined && this.#queries >= queries) ||
			(mediaDownloads !== undefined && this.#mediaDownloads >= mediaDownloads)
		);
	}
}

async function applySeedWrites(
	db: Kysely<Database>,
	seed: SeedFile,
	options: SeedApplyOptions,
	budget: SeedBudget | null,
	beforeWrites?: () => Promise<void>,
): Promise<{ result: SeedApplyResult; complete: boolean; progress: SeedApplyProgress }> {
	// Validate seed first
	const validation = validateSeed(seed, { validateContent: false });
	if (!validation.valid) {
		throw new SeedValidationError(validation.errors);
	}

	const {
		includeContent = false,
		storage,
		skipMediaDownload = false,
		onConflict = "skip",
	} = options;

	if (budget && onConflict !== "skip") {
		throw new Error('A seed budget requires onConflict: "skip"');
	}

	const contentFields = new Map<string, readonly ContentFieldDefinition[]>();
	const validationRegistry = new SchemaRegistry(db);
	const partialEntries = new Set<SeedContentEntry>();
	for (const slug of includeContent ? Object.keys(seed.content ?? {}) : []) {
		const existing = await validationRegistry.getCollectionWithFields(slug);
		const declared = seed.collections?.find((collection) => collection.slug === slug);
		if (!existing && !declared) {
			throw new SeedValidationError([`collection "${slug}" not found`]);
		}
		let fields: readonly ContentFieldDefinition[] = existing?.fields ?? [];
		if (declared && (!existing || onConflict === "update")) {
			for (const field of declared.fields) {
				const previous = existing?.fields.find((candidate) => candidate.slug === field.slug);
				if (previous && FIELD_TYPE_TO_COLUMN[field.type] !== previous.columnType) {
					throw new Error(
						`Cannot change field "${field.slug}": the underlying column type would change`,
					);
				}
			}
			const merged = new Map(fields.map((field) => [field.slug, field]));
			for (const field of seedContentFields(declared.fields)) {
				const previous = merged.get(field.slug);
				if (field.validation === undefined) field.validation = previous?.validation;
				if (field.defaultValue === undefined) field.defaultValue = previous?.defaultValue;
				if (
					field.type === "reference" &&
					previous?.validation?.relation &&
					!field.validation?.relation
				) {
					field.validation = {
						...field.validation,
						relation: previous.validation.relation,
						relationSide: previous.validation.relationSide,
						targetCollection: previous.validation.targetCollection,
					};
				}
				merged.set(field.slug, field);
			}
			fields = [...merged.values()];
		}
		if (existing && onConflict === "update") {
			const entries = seed.content?.[slug] ?? [];
			const defaultLocale = getI18nConfig()?.defaultLocale ?? seed.defaultLocale ?? "en";
			const matches = await findExistingSeedEntries(
				new ContentRepository(db),
				slug,
				entries,
				defaultLocale,
			);
			for (const entry of entries) {
				const { slug: entrySlug, locale } = seedEntryIdentity(entry, defaultLocale);
				if (matches.has(seedEntryKey(entry, entrySlug, locale))) partialEntries.add(entry);
			}
		}
		contentFields.set(slug, fields);
	}
	let timezone = seed.settings?.timezone ?? "UTC";
	if (
		[...contentFields.values()].some((fields) =>
			fields.some(
				(field) =>
					field.type === "datetime" ||
					field.validation?.subFields?.some((subField) => subField.type === "datetime"),
			),
		)
	) {
		const storedTimezone = await new OptionsRepository(db).get<string>("site:timezone");
		if (storedTimezone && (onConflict !== "update" || !seed.settings?.timezone))
			timezone = storedTimezone;
	}
	const contentErrors: string[] = [];
	for (const [slug, fields] of contentFields) {
		for (const [index, entry] of (seed.content?.[slug] ?? []).entries()) {
			contentErrors.push(
				...validateSeedContentData(
					slug,
					fields,
					entry.data,
					`content.${slug}[${index}].data`,
					timezone,
					partialEntries.has(entry),
				),
			);
		}
	}
	if (contentErrors.length > 0) {
		throw new SeedValidationError(contentErrors);
	}

	await beforeWrites?.();

	// Result counters
	const result: SeedApplyResult = {
		blockTypes: { created: 0, skipped: 0, updated: 0 },
		collections: { created: 0, skipped: 0, updated: 0 },
		fields: { created: 0, skipped: 0, updated: 0 },
		relations: { created: 0, skipped: 0, updated: 0 },
		taxonomies: { created: 0, skipped: 0, terms: 0 },
		bylines: { created: 0, skipped: 0, updated: 0 },
		menus: { created: 0, items: 0 },
		redirects: { created: 0, skipped: 0, updated: 0 },
		widgetAreas: { created: 0, widgets: 0 },
		sections: { created: 0, skipped: 0, updated: 0 },
		settings: { applied: 0 },
		content: { created: 0, skipped: 0, updated: 0 },
		media: { created: 0, skipped: 0 },
	};
	let complete = true;
	const progress: SeedApplyProgress = { done: 0, total: countSeedItems(seed, includeContent) };
	// With a budget, `onConflict` is "skip", so these counters count creations only.
	const mayCreateItem = (): boolean =>
		!budget ||
		result.taxonomies.terms + result.bylines.created + result.content.created === 0 ||
		!budget.isSpent();

	// Media context for $media resolution
	const mediaContext: MediaContext = {
		db,
		storage: storage ?? null,
		skipMediaDownload,
		mediaBasePath: options.mediaBasePath,
		mediaFiles: options.mediaFiles,
		mediaCache: new Map(),
		budget,
	};

	// Apply order (critical for foreign keys and references):
	// 1. Site settings
	// 2. Relations (so the fields that name them can resolve)
	// 3. Collections + Fields
	// 4. Taxonomy definitions + Terms
	// 5. Content (so menu refs can resolve)
	// 6. Menus + Menu items (can now resolve content refs)
	// 7. Redirects
	// 8. Widget areas + Widgets

	// Track seed content IDs for reference resolution (shared across content and menus)
	const seedIdMap = new Map<string, string>(); // seed id -> real entry id
	const seedBylineIdMap = new Map<string, string>(); // seed byline id -> real byline id
	const staleMarkedContentCollections = new Set<string>();
	const failedStaleContentCollections = new Set<string>();

	// Fallback locale for rows that omit an explicit `locale`. Prefer the runtime
	// config (runtime-driven seeds), then the seed's self-described `defaultLocale`
	// (CLI exports run outside the runtime), and only then `en`. Without the
	// seed-carried default, a non-`en` single-locale project would be rewritten to
	// `en` on apply (#1421).
	const defaultLocale = getI18nConfig()?.defaultLocale ?? seed.defaultLocale ?? "en";
	const markSeedContentCollectionStale = async (collectionSlug: string): Promise<void> => {
		if (staleMarkedContentCollections.has(collectionSlug)) return;
		const marked = await markContentMediaUsageCollectionStaleSafely(
			db,
			collectionSlug,
			"CONTENT_USAGE_STALE",
		);
		if (marked) {
			staleMarkedContentCollections.add(collectionSlug);
			failedStaleContentCollections.delete(collectionSlug);
		} else {
			failedStaleContentCollections.add(collectionSlug);
		}
	};
	const retryFailedSeedContentStaleMarks = async (): Promise<void> => {
		for (const collectionSlug of failedStaleContentCollections) {
			const marked = await markContentMediaUsageCollectionStaleSafely(
				db,
				collectionSlug,
				"CONTENT_USAGE_STALE",
			);
			if (marked) {
				staleMarkedContentCollections.add(collectionSlug);
				failedStaleContentCollections.delete(collectionSlug);
			}
		}
	};

	// 1. Site settings
	if (seed.settings) {
		await applySiteSettings(db, seed.settings, onConflict, result);
	}

	// 2. Declared relations, before the fields that name them
	if (seed.relations) {
		await applySeedRelations(db, seed.relations, seed.collections ?? [], onConflict, result);
	}

	if (seed.blockTypes) {
		const registry = new BlockTypeRegistry(db);
		for (const blockType of seed.blockTypes) {
			const existing = await registry.getBlockType(blockType.slug);
			await registry.applySeedBlockType(blockType, onConflict);
			if (!existing) result.blockTypes.created++;
			else if (onConflict === "update") result.blockTypes.updated++;
			else result.blockTypes.skipped++;
		}
	}

	// 3. Collections and Fields
	if (seed.collections) {
		const registry = new SchemaRegistry(db);
		const seedCollectionSlugs = new Set(seed.collections.map((collection) => collection.slug));
		const knownRelations = await readRelationEnds(db);
		const relationSlugs = new Set(knownRelations.keys());
		const externalTargetExists = new Map<string, boolean>();
		const pendingRelations: Array<{
			id: string;
			slug: string;
			parent_collection: string;
			child_collection: string;
			parent_label: string;
			parent_label_singular: string | null;
			child_label: string;
			max_children_per_parent: number | null;
		}> = [];

		for (const collection of seed.collections) {
			// Check if collection exists
			const existing = await registry.getCollection(collection.slug);

			if (existing) {
				if (onConflict === "error") {
					throw new Error(`Conflict: collection "${collection.slug}" already exists`);
				}

				if (onConflict === "update") {
					await assertEditorLayoutApplies(registry, collection, existing);
					await registry.updateCollection(collection.slug, {
						label: collection.label,
						labelSingular: collection.labelSingular,
						description: collection.description,
						icon: collection.icon,
						admin: collection.admin,
						supports: collection.supports || [],
						urlPattern: collection.urlPattern,
						routable: collection.routable,
						hidden: collection.hidden,
						sortOrder: collection.sortOrder,
						group: collection.group,
						commentsEnabled: collection.commentsEnabled,
						editLocking: collection.editLocking,
					});
					result.collections.updated++;

					// Update or create fields
					for (const field of collection.fields) {
						const existingField = await registry.getField(collection.slug, field.slug);
						await upsertSeedField(db, collection.slug, field, existingField, knownRelations);
						if (existingField) result.fields.updated++;
						else result.fields.created++;
					}

					// Second write: settings that name fields, now that fields exist.
					await applyFieldSettings(registry, collection);
					continue;
				}

				// skip
				result.collections.skipped++;
				result.fields.skipped += collection.fields.length;
				continue;
			}

			const fields = [];
			for (const field of collection.fields) {
				let fieldValidation = field.validation;
				// A field naming a relation binds to it; one naming only a target
				// collection gets a relation created for it below.
				const bound = resolveSeedFieldRelation(collection.slug, field, knownRelations);
				const targetCollection =
					!bound &&
					field.type === "reference" &&
					typeof fieldValidation?.targetCollection === "string"
						? fieldValidation.targetCollection
						: undefined;
				if (bound) {
					fieldValidation = { ...fieldValidation, ...bound };
				}
				if (targetCollection) {
					let targetExists = seedCollectionSlugs.has(targetCollection);
					if (!targetExists) {
						targetExists = externalTargetExists.get(targetCollection) ?? false;
						if (!externalTargetExists.has(targetCollection)) {
							targetExists = Boolean(await registry.getCollection(targetCollection));
							externalTargetExists.set(targetCollection, targetExists);
						}
					}
					if (!targetExists) {
						throw new SchemaError(
							`Target collection "${targetCollection}" not found`,
							"COLLECTION_NOT_FOUND",
						);
					}

					const relationId = ulid();
					const relationSlug = allocateSeedRelationName(collection.slug, field.slug, relationSlugs);
					pendingRelations.push({
						id: relationId,
						slug: relationSlug,
						parent_collection: collection.slug,
						child_collection: targetCollection,
						parent_label: collection.label,
						parent_label_singular: collection.labelSingular ?? null,
						child_label: field.label,
						max_children_per_parent: fieldValidation?.multiple ? null : 1,
					});
					fieldValidation = {
						...fieldValidation,
						relation: relationSlug,
						relationSide: "parent",
					};
				}

				fields.push({
					slug: field.slug,
					label: field.label,
					type: field.type,
					required: field.required || false,
					unique: field.unique || false,
					searchable: field.searchable || false,
					indexed: field.indexed || false,
					translatable: field.translatable,
					defaultValue: field.defaultValue,
					validation: fieldValidation,
					widget: field.widget,
					options: field.options,
				});
			}

			// Create a fresh seed schema in bulk to stay within D1's query budget.
			await registry.createSeedCollection(
				{
					slug: collection.slug,
					label: collection.label,
					labelSingular: collection.labelSingular,
					description: collection.description,
					icon: collection.icon,
					admin: collection.admin,
					supports: collection.supports || [],
					urlPattern: collection.urlPattern,
					routable: collection.routable,
					hidden: collection.hidden,
					sortOrder: collection.sortOrder,
					group: collection.group,
					commentsEnabled: collection.commentsEnabled,
					editLocking: collection.editLocking,
				},
				fields,
			);
			// titleField, dateField and editorLayout reference existing fields, so
			// set them after the schema exists.
			await applyFieldSettings(registry, collection);
			result.collections.created++;
			result.fields.created += collection.fields.length;
		}

		for (const relationBatch of chunks(pendingRelations, SEED_RELATION_INSERT_BATCH_SIZE)) {
			await db.insertInto("_emdash_relations").values(relationBatch).execute();
		}
	}

	// 4-5. Taxonomies
	if (seed.taxonomies) {
		const termSeedIdMap = new Map<string, string>();
		const taxonomiesBySeedId = new Map<string, SeedTaxonomy>();
		for (const taxonomy of seed.taxonomies) {
			if (taxonomy.id) taxonomiesBySeedId.set(taxonomy.id, taxonomy);
		}
		// Read before any entry applies: a structure write rewrites every locale's
		// definition, which would make a built-in look edited to later entries.
		const untouchedBuiltInDefIds = new Set(
			(
				await db
					.selectFrom("_emdash_taxonomy_defs")
					.select(["id", "label", "label_singular", "hierarchical", "collections"])
					.where("id", "in", [...BUILT_IN_TAXONOMY_DEFS.keys()])
					.execute()
			)
				.filter(isUntouchedBuiltInTaxonomyDef)
				.map((def) => def.id),
		);
		// Entries that declare their taxonomy's structure apply first: a translation's
		// terms need the structure its source entry may still replace.
		const declaresOwnStructure = (taxonomy: SeedTaxonomy) =>
			findTaxonomyStructureSource(taxonomy, taxonomiesBySeedId) === taxonomy;
		const orderedTaxonomies = [
			...seed.taxonomies.filter(declaresOwnStructure),
			...seed.taxonomies.filter((taxonomy) => !declaresOwnStructure(taxonomy)),
		];

		for (const taxonomy of orderedTaxonomies) {
			const defLocale = resolveConfiguredLocale(taxonomy.locale ?? defaultLocale);

			const defsOfName = await db
				.selectFrom("_emdash_taxonomy_defs")
				.select(["id", "locale"])
				.where("name", "=", taxonomy.name)
				.execute();
			// Prefer the canonical path when a legacy code-stamped row also exists.
			const matchingDefs = defsOfName
				.filter((def) => resolveConfiguredLocale(def.locale) === defLocale)
				.toSorted(
					(a, b) =>
						getLocaleRank(a.locale, defLocale) - getLocaleRank(b.locale, defLocale) ||
						a.id.localeCompare(b.id),
				);
			const existingDef = matchingDefs[0];
			const unclaimed = existingDef !== undefined && untouchedBuiltInDefIds.has(existingDef.id);
			if (existingDef && onConflict === "error" && !unclaimed) {
				throw new Error(`Conflict: taxonomy "${taxonomy.name}" (${defLocale}) already exists`);
			}
			const replacesDef = onConflict === "update" || unclaimed;

			// The structure belongs to the taxonomy, not the locale: a translation takes
			// the one its source entry left, and an existing taxonomy's is rewritten only
			// by a source entry that replaces its definition or finds nothing but untouched
			// built-in definitions of it, in any locale.
			const existingStructure = await findTaxonomyStructure(db, taxonomy.name);
			const replacesStructure =
				replacesDef || defsOfName.every((def) => untouchedBuiltInDefIds.has(def.id));
			const writesStructure = !existingStructure || (replacesStructure && !taxonomy.translationOf);
			const structure =
				existingStructure && !writesStructure
					? existingStructure
					: {
							hierarchical: taxonomy.hierarchical ?? existingStructure?.hierarchical ?? false,
							collections: taxonomy.collections ?? existingStructure?.collections ?? [],
						};
			const defId = existingDef?.id ?? ulid();
			const translationGroup = writesStructure
				? await saveTaxonomyStructure(db, taxonomy.name, existingStructure?.id ?? defId, structure)
				: existingStructure.id;

			if (existingDef) {
				if (replacesDef) {
					await db
						.updateTable("_emdash_taxonomy_defs")
						.set({ label: taxonomy.label, label_singular: taxonomy.labelSingular ?? null })
						.where("id", "=", existingDef.id)
						.execute();
				} else {
					result.taxonomies.skipped++;
				}
			} else {
				await db
					.insertInto("_emdash_taxonomy_defs")
					.values({
						id: defId,
						name: taxonomy.name,
						label: taxonomy.label,
						label_singular: taxonomy.labelSingular ?? null,
						hierarchical: structure.hierarchical ? 1 : 0,
						collections: JSON.stringify(structure.collections),
						locale: defLocale,
						translation_group: translationGroup,
					})
					.execute();
				result.taxonomies.created++;
			}

			// Create terms (if provided)
			if (includeContent && taxonomy.terms && taxonomy.terms.length > 0) {
				const termRepo = new TaxonomyRepository(db);
				const existingTerms = await findExistingSeedTerms(db, taxonomy.name, taxonomy.terms);

				if (structure.hierarchical) {
					const applied = await applyHierarchicalTerms(
						termRepo,
						taxonomy.name,
						defLocale,
						taxonomy.terms,
						existingTerms,
						termSeedIdMap,
						result,
						onConflict,
						mayCreateItem,
					);
					progress.done += applied.processed;
					complete = applied.complete;
				} else {
					for (const term of taxonomy.terms) {
						const termLocale = resolveConfiguredLocale(term.locale ?? defLocale);
						const termKey = seedTermKey(termLocale, term.slug);
						const existingId = existingTerms.get(termKey);
						if (existingId) {
							if (onConflict === "error") {
								throw new Error(
									`Conflict: taxonomy term "${term.slug}" in "${taxonomy.name}" (${termLocale}) already exists`,
								);
							}
							if (onConflict === "update") {
								await termRepo.update(existingId, {
									label: term.label,
									data: term.description ? { description: term.description } : {},
								});
								result.taxonomies.terms++;
							}
							if (term.id) termSeedIdMap.set(term.id, existingId);
							progress.done++;
						} else {
							if (!mayCreateItem()) {
								complete = false;
								break;
							}
							const translationOf = term.translationOf
								? termSeedIdMap.get(term.translationOf)
								: undefined;
							const created = await termRepo.create({
								name: taxonomy.name,
								slug: term.slug,
								label: term.label,
								data: term.description ? { description: term.description } : undefined,
								locale: termLocale,
								translationOf,
							});
							existingTerms.set(termKey, created.id);
							if (term.id) termSeedIdMap.set(term.id, created.id);
							result.taxonomies.terms++;
							progress.done++;
						}
					}
				}
			}
			if (!complete) break;
		}

		// Seeded/updated defs change which taxonomies exist — clear the
		// isolate-wide defs + names caches so later reads in this isolate
		// (e.g. an auto-seed triggered mid-request) reflect them immediately.
		const { invalidateTaxonomyDefsCache } = await import("../taxonomies/index.js");
		invalidateTaxonomyDefsCache();
	}

	// 6. Bylines
	if (complete && includeContent && seed.bylines) {
		const bylineRepo = new BylineRepository(db);
		const existingBylines = await findExistingSeedBylines(
			db,
			seed.bylines.map((byline) => byline.slug),
		);
		for (const byline of seed.bylines) {
			const existingId = existingBylines.get(byline.slug);
			if (existingId) {
				if (onConflict === "error") {
					throw new Error(`Conflict: byline "${byline.slug}" already exists`);
				}

				if (onConflict === "update") {
					// Resolve the avatar (reusing an existing media row by storage
					// key, so re-running an update stays idempotent). Only relink
					// when the seed supplies an avatar; otherwise leave the existing
					// one untouched.
					const avatar = byline.avatar ? await resolveSeedBylineAvatar(db, byline.avatar) : null;
					try {
						const updated = await bylineRepo.update(existingId, {
							displayName: byline.displayName,
							bio: byline.bio ?? null,
							websiteUrl: byline.websiteUrl ?? null,
							isGuest: byline.isGuest,
							...(avatar ? { avatarMediaId: avatar.id } : {}),
						});
						// update() returns null (no throw) if the row vanished between
						// the lookup and here; treat that as a failure so the catch
						// cleans up any freshly-created avatar media instead of leaking it.
						if (!updated) {
							throw new Error(`Byline "${byline.slug}" disappeared during update`);
						}
					} catch (error) {
						// withTransaction is a no-op on D1, so undo a freshly-created
						// media row by hand to avoid orphaning it.
						if (avatar?.created) await deleteMediaRow(db, avatar.id);
						throw error;
					}
					seedBylineIdMap.set(byline.id, existingId);
					result.bylines.updated++;
					if (avatar?.created) result.media.created++;
					progress.done++;
					continue;
				}

				// skip
				seedBylineIdMap.set(byline.id, existingId);
				result.bylines.skipped++;
				progress.done++;
				continue;
			}

			if (!mayCreateItem()) {
				complete = false;
				break;
			}
			const avatar = byline.avatar ? await resolveSeedBylineAvatar(db, byline.avatar) : null;
			let createdId: string;
			try {
				const created = await bylineRepo.create({
					slug: byline.slug,
					displayName: byline.displayName,
					bio: byline.bio ?? null,
					websiteUrl: byline.websiteUrl ?? null,
					isGuest: byline.isGuest,
					avatarMediaId: avatar?.id ?? null,
				});
				createdId = created.id;
			} catch (error) {
				if (avatar?.created) await deleteMediaRow(db, avatar.id);
				throw error;
			}
			existingBylines.set(byline.slug, createdId);
			seedBylineIdMap.set(byline.id, createdId);
			result.bylines.created++;
			if (avatar?.created) result.media.created++;
			progress.done++;
		}
	}

	// 7. Content (created before menus so refs can resolve)
	if (complete && includeContent && seed.content) {
		const contentRepo = new ContentRepository(db);
		const schemaRegistry = new SchemaRegistry(db);
		// Settings and fields are all written above, so every entry can share the
		// timezone and datetime fields read for its collection.
		const datetimeContexts: DatetimeContextCache = new Map();

		try {
			// Create content entries
			for (const [collectionSlug, entries] of Object.entries(seed.content)) {
				const clearedTaxonomyGroups = new Set<string>();
				const collectionInfo = await schemaRegistry.getCollectionWithFields(collectionSlug);
				const collectionRoutable = collectionInfo?.routable !== false;
				const referenceFields = referenceFieldsOf(collectionInfo);
				const resolvedBlockTypes = collectionInfo?.fields.some((field) => field.type === "blocks")
					? await resolveBlockTypes(db)
					: undefined;
				const existingEntries = await findExistingSeedEntries(
					contentRepo,
					collectionSlug,
					entries,
					defaultLocale,
				);
				const entriesWithoutLiveMatch = entries.filter((entry) => {
					const { slug, locale } = seedEntryIdentity(entry, defaultLocale);
					return !existingEntries.has(seedEntryKey(entry, slug, locale));
				});
				const trashedEntries = await findExistingSeedEntries(
					contentRepo,
					collectionSlug,
					entriesWithoutLiveMatch,
					defaultLocale,
					true,
				);
				for (const entry of entries) {
					const { slug: entrySlug, locale: entryLocale } = seedEntryIdentity(entry, defaultLocale);
					const entryKey = seedEntryKey(entry, entrySlug, entryLocale);
					const existing = existingEntries.get(entryKey);

					if (!existing) {
						const trashed = trashedEntries.get(entryKey);
						if (trashed) {
							if (onConflict === "error") {
								throw new Error(
									`Conflict: content "${entrySlug ?? entry.id}" in "${collectionSlug}" already exists (in trash)`,
								);
							}
							console.warn(
								`content.${collectionSlug}: "${entrySlug ?? entry.id}" (${entryLocale}) exists in the trash — skipping`,
							);
							result.content.skipped++;
							progress.done++;
							continue;
						}
					}

					if (existing) {
						if (onConflict === "error") {
							throw new Error(
								`Conflict: content "${entrySlug ?? entry.id}" in "${collectionSlug}" already exists`,
							);
						}

						if (onConflict === "update") {
							// Resolve $ref and $media in data
							let resolvedData = await resolveReferences(
								entry.data,
								seedIdMap,
								mediaContext,
								result,
							);
							if (collectionInfo) {
								resolvedData = await normalizeBlocksData(
									db,
									collectionInfo,
									resolvedData,
									existing.data,
									{ restoreBlocks: true },
									false,
									resolvedBlockTypes,
								);
							}
							// Reference fields are storage-less — route their resolved values to
							// edges and keep them out of the column/revision data.
							const { columnData, edges } = splitReferenceFields(
								collectionSlug,
								referenceFields,
								resolvedData,
							);

							// Update content + bylines + taxonomies atomically
							const status = entry.status || "published";
							let contentMutated = false;
							try {
								await withTransaction(db, async (trx) => {
									const trxContentRepo = new ContentRepository(trx, datetimeContexts);
									const trxBylineRepo = new BylineRepository(trx);
									const trxRevisionRepo = new RevisionRepository(trx, datetimeContexts);

									const updated = await trxContentRepo.update(collectionSlug, existing.id, {
										status,
										data: columnData,
									});
									contentMutated = true;

									await applyContentBylines(
										trxBylineRepo,
										collectionSlug,
										existing.id,
										entry,
										seedBylineIdMap,
										true,
									);
									await applyContentTaxonomies(
										trx,
										collectionSlug,
										existing.id,
										entry,
										existing.locale ?? entryLocale,
										existing.translationGroup ?? existing.id,
										clearedTaxonomyGroups,
									);
									await applyContentReferences(trx, collectionSlug, existing.id, edges);

									// Seed is declarative — when status is "published", promote to a live
									// revision so the admin UI shows "Unpublish" instead of "Save & Publish"
									// and `live_revision_id` is populated for downstream queries.
									//
									// Create a fresh revision from the updated data and stage it as the
									// draft so `publish()` picks it up instead of re-syncing stale data
									// from an existing live revision.
									if (status === "published") {
										const draft = await trxRevisionRepo.create({
											collection: collectionSlug,
											entryId: existing.id,
											data: columnData,
											liveData: updated.data,
										});
										try {
											await trxContentRepo.setDraftRevision(collectionSlug, existing.id, draft.id);
											await trxContentRepo.publish(
												collectionSlug,
												existing.id,
												undefined,
												false,
												undefined,
												true,
												collectionRoutable,
											);
										} catch (error) {
											try {
												await trxRevisionRepo.deleteIfUnreferenced(
													collectionSlug,
													existing.id,
													draft.id,
												);
											} catch (cleanupError) {
												console.error(
													`[seed] Failed to clean up unstaged revision ${draft.id}:`,
													cleanupError,
												);
											}
											throw error;
										}
									}
								});
							} catch (error) {
								if (contentMutated) await markSeedContentCollectionStale(collectionSlug);
								throw error;
							}

							seedIdMap.set(entry.id, existing.id);
							result.content.updated++;
							progress.done++;
							await markSeedContentCollectionStale(collectionSlug);
							continue;
						}

						// skip
						result.content.skipped++;
						seedIdMap.set(entry.id, existing.id);
						progress.done++;
						continue;
					}

					if (!mayCreateItem()) {
						complete = false;
						break;
					}

					// Resolve $ref and $media in data
					let resolvedData = await resolveReferences(entry.data, seedIdMap, mediaContext, result);
					if (collectionInfo) {
						resolvedData = await normalizeBlocksData(
							db,
							collectionInfo,
							resolvedData,
							{},
							{ restoreBlocks: true },
							false,
							resolvedBlockTypes,
						);
					}
					// Reference fields are storage-less — route their resolved values to
					// edges and keep them out of the column/revision data.
					const { columnData, edges } = splitReferenceFields(
						collectionSlug,
						referenceFields,
						resolvedData,
					);

					// Resolve translationOf: map from seed-local ID to real EmDash ID
					let translationOf: string | undefined;
					if (entry.translationOf) {
						const sourceId = seedIdMap.get(entry.translationOf);
						if (!sourceId) {
							console.warn(
								`content.${collectionSlug}: translationOf "${entry.translationOf}" not found (not yet created or missing). Skipping translation link.`,
							);
						} else {
							translationOf = sourceId;
						}
					}

					// Create entry + bylines + taxonomies atomically
					const status = entry.status || "published";
					let contentMutated = false;
					let created: Awaited<ReturnType<ContentRepository["create"]>>;
					try {
						created = await withTransaction(db, async (trx) => {
							const trxContentRepo = new ContentRepository(trx, datetimeContexts);
							const trxBylineRepo = new BylineRepository(trx);

							const item = await trxContentRepo.create({
								...(entrySlug ? {} : { id: entry.id }),
								type: collectionSlug,
								slug: entrySlug,
								status,
								data: columnData,
								locale: entryLocale,
								translationOf,
								publishedAt: status === "published" ? new Date().toISOString() : null,
							});
							contentMutated = true;

							await applyContentBylines(
								trxBylineRepo,
								collectionSlug,
								item.id,
								entry,
								seedBylineIdMap,
							);
							await applyContentTaxonomies(
								trx,
								collectionSlug,
								item.id,
								entry,
								entryLocale,
								undefined,
								clearedTaxonomyGroups,
							);
							await applyContentReferences(trx, collectionSlug, item.id, edges);

							// Seed is declarative — when status is "published", promote to a live
							// revision so the admin UI shows "Unpublish" instead of "Save & Publish"
							// and `live_revision_id` is populated for downstream queries.
							if (status === "published") {
								await trxContentRepo.publish(
									collectionSlug,
									item.id,
									undefined,
									false,
									undefined,
									true,
									collectionRoutable,
								);
							}

							return item;
						});
					} catch (error) {
						if (contentMutated) await markSeedContentCollectionStale(collectionSlug);
						throw error;
					}

					seedIdMap.set(entry.id, created.id);
					existingEntries.set(entryKey, created);
					result.content.created++;
					progress.done++;
					await markSeedContentCollectionStale(collectionSlug);
				}
				if (!complete) break;
			}
		} finally {
			await retryFailedSeedContentStaleMarks();
		}
	}

	if (complete && !mayCreateItem()) {
		complete = false;
	}
	if (!complete) {
		await invalidateSeedCaches();
		return { result, complete, progress };
	}

	// 8. Menus and Menu Items (after content so refs can resolve)
	if (seed.menus) {
		// seed-local id -> resolved info, used to wire `translationOf` refs.
		const menuSeedIdMap = new Map<string, { id: string; translationGroup: string }>();
		// Shared across menus: translated items reference anchor items in sibling menus.
		const itemSeedIdMap = new Map<string, { id: string; translationGroup: string }>();
		const menuIds: string[] = [];
		const itemRows: Insertable<MenuItemTable>[] = [];

		try {
			for (const menu of seed.menus) {
				const locale = resolveConfiguredLocale(menu.locale ?? defaultLocale);
				let lookup = db
					.selectFrom("_emdash_menus")
					.selectAll()
					.where("name", "=", menu.name)
					.where(localeMatches("locale", locale))
					.orderBy(localeOrder("locale", locale), "asc")
					.orderBy("id", "asc");
				const existingMenu = await lookup.executeTakeFirst();

				let menuId: string;
				let translationGroup: string;

				if (existingMenu) {
					menuId = existingMenu.id;
					translationGroup = existingMenu.translation_group ?? existingMenu.id;
				} else {
					menuId = ulid();
					// Resolve translationOf to the source menu's translation_group.
					translationGroup = menuId;
					if (menu.translationOf) {
						const source = menuSeedIdMap.get(menu.translationOf);
						if (source) translationGroup = source.translationGroup;
						else
							console.warn(
								`menu "${menu.name}" (${locale}): translationOf "${menu.translationOf}" not found yet; minting a fresh group.`,
							);
					}
					const inserted = await db
						.insertInto("_emdash_menus")
						.values({
							id: menuId,
							name: menu.name,
							label: menu.label,
							created_at: new Date().toISOString(),
							updated_at: new Date().toISOString(),
							locale,
							translation_group: translationGroup,
						})
						.onConflict((conflict) => conflict.columns(["name", "locale"]).doNothing())
						.returning("id")
						.executeTakeFirst();
					if (inserted) {
						result.menus.created++;
					} else {
						const concurrentMenu = await lookup.executeTakeFirstOrThrow();
						menuId = concurrentMenu.id;
						translationGroup = concurrentMenu.translation_group ?? concurrentMenu.id;
					}
				}

				if (menu.id) menuSeedIdMap.set(menu.id, { id: menuId, translationGroup });

				// Create menu items
				menuIds.push(menuId);
				const itemCount = collectMenuItems(
					itemRows,
					menuId,
					existingMenu?.locale ?? locale,
					menu.items,
					null, // parent_id
					0, // sort_order
					seedIdMap,
					itemSeedIdMap,
				);
				result.menus.items += itemCount;
			}

			// Keep translated menus in the same replacement: their items share
			// translation groups minted while collecting the rows.
			const buildStatements = (target: Kysely<Database>) => [
				...menuIds.map((id) => target.deleteFrom("_emdash_menu_items").where("menu_id", "=", id)),
				...chunks(itemRows, SEED_MENU_ITEM_INSERT_BATCH_SIZE).map((rows) =>
					target.insertInto("_emdash_menu_items").values(rows),
				),
			];
			await replaceSeedChildren(db, "_emdash_menus", menuIds, buildStatements);
		} finally {
			invalidateMenuObjectCache();
		}
	}

	// 9. Redirects
	if (seed.redirects) {
		const redirectRepo = new RedirectRepository(db);

		for (const redirect of seed.redirects) {
			const existing = await redirectRepo.findBySource(redirect.source);
			if (existing) {
				if (onConflict === "error") {
					throw new Error(`Conflict: redirect "${redirect.source}" already exists`);
				}

				if (onConflict === "update") {
					await redirectRepo.update(existing.id, {
						destination: redirect.destination,
						type: redirect.type,
						enabled: redirect.enabled,
						groupName: redirect.groupName,
					});
					result.redirects.updated++;
					continue;
				}

				// skip
				result.redirects.skipped++;
				continue;
			}

			await redirectRepo.create({
				source: redirect.source,
				destination: redirect.destination,
				type: redirect.type,
				enabled: redirect.enabled,
				groupName: redirect.groupName,
			});
			result.redirects.created++;
		}
	}

	// 10. Widget Areas and Widgets
	if (seed.widgetAreas) {
		try {
			const areaIds: string[] = [];
			const widgetRows: Insertable<WidgetTable>[] = [];
			for (const area of seed.widgetAreas) {
				// Check if area exists
				const lookup = db
					.selectFrom("_emdash_widget_areas")
					.selectAll()
					.where("name", "=", area.name);
				const existingArea = await lookup.executeTakeFirst();

				let areaId: string;

				if (existingArea) {
					areaId = existingArea.id;
				} else {
					// Create area
					areaId = ulid();
					const inserted = await db
						.insertInto("_emdash_widget_areas")
						.values({
							id: areaId,
							name: area.name,
							label: area.label,
							description: area.description ?? null,
						})
						.onConflict((conflict) => conflict.column("name").doNothing())
						.returning("id")
						.executeTakeFirst();
					if (inserted) {
						result.widgetAreas.created++;
					} else {
						areaId = (await lookup.executeTakeFirstOrThrow()).id;
					}
				}

				areaIds.push(areaId);
				for (let i = 0; i < area.widgets.length; i++) {
					const widget = area.widgets[i];
					widgetRows.push(createSeedWidgetRow(areaId, widget, i));
					result.widgetAreas.widgets++;
				}
			}
			await replaceSeedChildren(db, "_emdash_widget_areas", areaIds, (target) => [
				...areaIds.map((id) => target.deleteFrom("_emdash_widgets").where("area_id", "=", id)),
				...chunks(widgetRows, SEED_WIDGET_INSERT_BATCH_SIZE).map((rows) =>
					target.insertInto("_emdash_widgets").values(rows),
				),
			]);
		} finally {
			invalidateWidgetObjectCache();
		}
	}

	// 11. Sections
	if (seed.sections) {
		for (const section of seed.sections) {
			// Check if section exists
			const existing = await db
				.selectFrom("_emdash_sections")
				.select("id")
				.where("slug", "=", section.slug)
				.executeTakeFirst();

			if (existing) {
				if (onConflict === "error") {
					throw new Error(`Conflict: section "${section.slug}" already exists`);
				}

				if (onConflict === "update") {
					await db
						.updateTable("_emdash_sections")
						.set({
							title: section.title,
							description: section.description ?? null,
							keywords: section.keywords ? JSON.stringify(section.keywords) : null,
							content: JSON.stringify(section.content),
							source: section.source || "theme",
							updated_at: new Date().toISOString(),
						})
						.where("id", "=", existing.id)
						.execute();
					result.sections.updated++;
					continue;
				}

				// skip
				result.sections.skipped++;
				continue;
			}

			const id = ulid();
			const now = new Date().toISOString();

			await db
				.insertInto("_emdash_sections")
				.values({
					id,
					slug: section.slug,
					title: section.title,
					description: section.description ?? null,
					keywords: section.keywords ? JSON.stringify(section.keywords) : null,
					content: JSON.stringify(section.content),
					preview_media_id: null,
					source: section.source || "theme",
					theme_id: section.source === "theme" ? section.slug : null,
					created_at: now,
					updated_at: now,
				})
				.execute();

			result.sections.created++;
		}
	}

	// 11. Enable search for collections that have `search` in supports
	if (seed.collections) {
		const ftsManager = new FTSManager(db);

		for (const collection of seed.collections) {
			if (collection.supports?.includes("search")) {
				// Check if there are searchable fields
				const searchableFields = await ftsManager.getSearchableFields(collection.slug);
				if (searchableFields.length > 0) {
					try {
						await ftsManager.enableSearch(collection.slug);
					} catch (err) {
						// Log but don't fail - search can be enabled manually later
						console.warn(`Failed to enable search for ${collection.slug}:`, err);
					}
				}
			}
		}
	}

	if (result.redirects.created + result.redirects.updated > 0) {
		const { publishRedirectChanges } = await import("../redirects/artifacts.js");
		await publishRedirectChanges(db);
	}
	await invalidateSeedCaches();

	return { result, complete, progress };
}

function countSeedItems(seed: SeedFile, includeContent: boolean): number {
	if (!includeContent) return 0;
	const terms = (seed.taxonomies ?? []).reduce(
		(total, taxonomy) => total + (taxonomy.terms?.length ?? 0),
		0,
	);
	const entries = Object.values(seed.content ?? {}).reduce(
		(total, collectionEntries) => total + collectionEntries.length,
		0,
	);
	return terms + (seed.bylines?.length ?? 0) + entries;
}

function seedTermKey(locale: string, slug: string): string {
	return `${locale}::${slug}`;
}

/**
 * Find which of a taxonomy's seed terms already exist, as term ids keyed by
 * `seedTermKey`. Each query covers a batch of slugs.
 */
async function findExistingSeedTerms(
	db: Kysely<Database>,
	taxonomyName: string,
	terms: SeedTaxonomyTerm[],
): Promise<Map<string, string>> {
	const selected = new Map<string, { id: string; locale: string }>();
	for (const batch of chunks([...new Set(terms.map((term) => term.slug))], SQL_BATCH_SIZE)) {
		const rows = await db
			.selectFrom("taxonomies")
			.select(["id", "slug", "locale"])
			.where("name", "=", taxonomyName)
			.where("slug", "in", batch)
			.execute();
		for (const row of rows) {
			const canonicalLocale = resolveConfiguredLocale(row.locale);
			const key = seedTermKey(canonicalLocale, row.slug);
			const previous = selected.get(key);
			if (
				previous === undefined ||
				getLocaleRank(row.locale, canonicalLocale) <
					getLocaleRank(previous.locale, canonicalLocale) ||
				(getLocaleRank(row.locale, canonicalLocale) ===
					getLocaleRank(previous.locale, canonicalLocale) &&
					row.id.localeCompare(previous.id) < 0)
			) {
				selected.set(key, { id: row.id, locale: row.locale });
			}
		}
	}
	return new Map(Array.from(selected, ([key, value]) => [key, value.id]));
}

/**
 * Match seed bylines by slug, preferring a path over its stored code aliases.
 * Across different configured locales, keep the lowest-locale selection.
 */
async function findExistingSeedBylines(
	db: Kysely<Database>,
	slugs: string[],
): Promise<Map<string, string>> {
	const existing = new Map<string, { id: string; locale: string }>();
	for (const batch of chunks([...new Set(slugs)], SQL_BATCH_SIZE)) {
		const rows = await db
			.selectFrom("_emdash_bylines")
			.select(["id", "slug", "locale"])
			.where("slug", "in", batch)
			.orderBy("locale", "asc")
			.orderBy("id", "asc")
			.execute();
		for (const row of rows) {
			const previous = existing.get(row.slug);
			const locale = resolveConfiguredLocale(row.locale);
			if (
				!previous ||
				(resolveConfiguredLocale(previous.locale) === locale &&
					getLocaleRank(row.locale, locale) < getLocaleRank(previous.locale, locale))
			)
				existing.set(row.slug, row);
		}
	}
	return new Map(Array.from(existing, ([slug, row]) => [slug, row.id]));
}

/**
 * Invalidate caches that may have been affected by seed data.
 * Seed creates bylines, redirects, and collections, all of which
 * have module-level caches in the hot path.
 */
async function invalidateSeedCaches(): Promise<void> {
	const { invalidateBylineCache } = await import("../bylines/index.js");
	const { invalidateRedirectCache } = await import("../redirects/cache.js");
	const { invalidateUrlPatternCache } = await import("../query.js");
	invalidateBylineCache();
	invalidateRedirectCache();
	invalidateUrlPatternCache();
}

function seedEntryIdentity(
	entry: SeedContentEntry,
	defaultLocale: string,
): { slug: string | null; locale: string } {
	return {
		slug: typeof entry.slug === "string" && entry.slug.trim().length > 0 ? entry.slug : null,
		// Resolve the entry's locale up front so a non-`en` single-locale
		// export (which omits `locale`) is filed under the project default
		// rather than `en`.
		locale: resolveConfiguredLocale(entry.locale ?? defaultLocale),
	};
}

/** Every relation the database knows, by slug, with the collections it joins. */
type RelationEnds = Map<string, { parentCollection: string; childCollection: string }>;

async function readRelationEnds(db: Kysely<Database>): Promise<RelationEnds> {
	const rows = await db
		.selectFrom("_emdash_relations")
		.select(["slug", "parent_collection", "child_collection"])
		.execute();
	return new Map(
		rows.map((row) => [
			row.slug,
			{ parentCollection: row.parent_collection, childCollection: row.child_collection },
		]),
	);
}

/**
 * Resolve the relation a seed reference field names, and which end of it this
 * collection sits on.
 *
 * `relationSide` is only needed for a self-referential relation, where both ends
 * are this collection; otherwise the side follows from which end matches.
 * `targetCollection` is the collection at the other end, derived rather than
 * trusted, so a seed cannot declare a target the relation disagrees with.
 */
function resolveSeedFieldRelation(
	collectionSlug: string,
	field: SeedField,
	knownRelations: RelationEnds,
): { relation: string; relationSide: "parent" | "child"; targetCollection: string } | null {
	if (field.type !== "reference") return null;
	const named = field.validation?.relation;
	if (typeof named !== "string" || named.length === 0) return null;

	const relation = knownRelations.get(named);
	if (!relation) {
		throw new SchemaError(`Relation "${named}" not found`, "RELATION_NOT_FOUND");
	}

	const declared = field.validation?.relationSide;
	const side =
		declared === "parent" || declared === "child"
			? declared
			: relation.parentCollection === collectionSlug
				? "parent"
				: "child";

	const end = side === "parent" ? relation.parentCollection : relation.childCollection;
	if (end !== collectionSlug) {
		throw new SchemaError(
			`Relation "${named}" has no ${side} end on collection "${collectionSlug}"`,
			"VALIDATION_ERROR",
		);
	}

	return {
		relation: named,
		relationSide: side,
		targetCollection: side === "parent" ? relation.childCollection : relation.parentCollection,
	};
}

/**
 * Create or update the relations a seed declares, before the fields that name
 * them.
 *
 * A relation's two collections are fixed once it exists: changing one would
 * leave its links pointing into a collection that is no longer an end of it, so
 * a seed that names different ones fails rather than rewriting the row. Labels
 * and limits are updated under `onConflict: "update"`.
 */
async function applySeedRelations(
	db: Kysely<Database>,
	relations: SeedRelation[],
	seedCollections: SeedCollection[],
	onConflict: "skip" | "update" | "error",
	result: SeedApplyResult,
): Promise<void> {
	const existing = await readRelationEnds(db);
	const known = new Set(seedCollections.map((collection) => collection.slug));
	for (const row of await db.selectFrom("_emdash_collections").select("slug").execute()) {
		known.add(row.slug);
	}

	const now = new Date().toISOString();
	for (const relation of relations) {
		for (const end of [relation.parentCollection, relation.childCollection]) {
			if (!known.has(end)) {
				throw new SchemaError(
					`Relation "${relation.slug}" names collection "${end}", which does not exist`,
					"COLLECTION_NOT_FOUND",
				);
			}
		}

		const current = existing.get(relation.slug);
		if (current) {
			if (
				current.parentCollection !== relation.parentCollection ||
				current.childCollection !== relation.childCollection
			) {
				throw new SchemaError(
					`Relation "${relation.slug}" joins ${current.parentCollection} to ${current.childCollection}; ` +
						`a relation's collections cannot change`,
					"RELATION_COLLECTIONS_IMMUTABLE",
				);
			}
			if (onConflict === "error") {
				throw new Error(`Conflict: relation "${relation.slug}" already exists`);
			}
			if (onConflict !== "update") {
				result.relations.skipped++;
				continue;
			}
			await db
				.updateTable("_emdash_relations")
				.set({
					parent_label: relation.parentLabel,
					parent_label_singular: relation.parentLabelSingular ?? null,
					child_label: relation.childLabel,
					child_label_singular: relation.childLabelSingular ?? null,
					max_children_per_parent: relation.maxChildrenPerParent ?? null,
					max_parents_per_child: relation.maxParentsPerChild ?? null,
					updated_at: now,
				})
				.where("slug", "=", relation.slug)
				.execute();
			result.relations.updated++;
			continue;
		}

		await db
			.insertInto("_emdash_relations")
			.values({
				id: ulid(),
				slug: relation.slug,
				parent_collection: relation.parentCollection,
				child_collection: relation.childCollection,
				parent_label: relation.parentLabel,
				parent_label_singular: relation.parentLabelSingular ?? null,
				child_label: relation.childLabel,
				child_label_singular: relation.childLabelSingular ?? null,
				max_children_per_parent: relation.maxChildrenPerParent ?? null,
				max_parents_per_child: relation.maxParentsPerChild ?? null,
				created_at: now,
				updated_at: now,
			})
			.execute();
		existing.set(relation.slug, {
			parentCollection: relation.parentCollection,
			childCollection: relation.childCollection,
		});
		result.relations.created++;
	}
}

function allocateSeedRelationName(
	collectionSlug: string,
	fieldSlug: string,
	usedNames: Set<string>,
): string {
	const baseName = `${collectionSlug}_${fieldSlug}`.slice(0, 63);
	for (let attempt = 0; attempt < SEED_RELATION_NAME_MAX_ATTEMPTS; attempt++) {
		const suffix = attempt === 0 ? "" : `_${attempt + 1}`;
		const name = attempt === 0 ? baseName : `${baseName.slice(0, 63 - suffix.length)}${suffix}`;
		if (!usedNames.has(name)) {
			usedNames.add(name);
			return name;
		}
	}
	throw new SchemaError("Could not allocate a unique relation name", "RELATION_NAME_CONFLICT");
}

/**
 * Slugful entries use the existing locale-aware key. Slugless seed entries
 * persist their seed ID, which keeps re-application idempotent.
 */
function seedEntryKey(entry: SeedContentEntry, slug: string | null, locale: string): string {
	return slug === null ? `id:${entry.id}` : `slug:${locale}:${slug}`;
}

/**
 * Find which of a collection's seed entries already exist, keyed by
 * `seedEntryKey`. Each query covers a batch of entries.
 */
async function findExistingSeedEntries(
	repo: ContentRepository,
	collectionSlug: string,
	entries: SeedContentEntry[],
	defaultLocale: string,
	includeTrashed = false,
): Promise<Map<string, ContentItem>> {
	const identities = entries.map((entry) => ({
		entry,
		...seedEntryIdentity(entry, defaultLocale),
	}));
	const slugsByLocale = new Map<string, string[]>();
	for (const { slug, locale } of identities) {
		if (slug === null) continue;
		const slugs = slugsByLocale.get(locale);
		if (slugs) slugs.push(slug);
		else slugsByLocale.set(locale, [slug]);
	}

	const bySlug = new Map<string, Map<string, ContentItem>>();
	for (const [locale, slugs] of slugsByLocale) {
		bySlug.set(
			locale,
			await repo.findManyBySlugsInLocale(collectionSlug, slugs, locale, { includeTrashed }),
		);
	}
	const byId = await repo.findManyByIds(
		collectionSlug,
		identities.filter(({ slug }) => slug === null).map(({ entry }) => entry.id),
		{ includeTrashed },
	);

	const existing = new Map<string, ContentItem>();
	for (const { entry, slug, locale } of identities) {
		const item = slug === null ? byId.get(entry.id) : bySlug.get(locale)?.get(slug);
		if (item) existing.set(seedEntryKey(entry, slug, locale), item);
	}
	return existing;
}

/**
 * Apply hierarchical taxonomy terms (parents before children). Stops before
 * creating a term once `mayCreate` returns false, and returns how many terms
 * were found or created.
 */
async function applyHierarchicalTerms(
	termRepo: TaxonomyRepository,
	taxonomyName: string,
	defLocale: string,
	terms: SeedTaxonomyTerm[],
	existingTerms: Map<string, string>,
	termSeedIdMap: Map<string, string>,
	result: SeedApplyResult,
	onConflict: "skip" | "update" | "error",
	mayCreate: () => boolean,
): Promise<{ processed: number; complete: boolean }> {
	let processed = 0;
	// "locale::slug" -> id, so the same slug can resolve per locale.
	const slugToId = new Map<string, string>();
	const resolveTermLocale = (term: SeedTaxonomyTerm) =>
		resolveConfiguredLocale(term.locale ?? defLocale);

	// Multiple passes — handles deep nesting and translationOf forward refs.
	let remaining = [...terms];
	let maxPasses = 10;

	while (remaining.length > 0 && maxPasses > 0) {
		const processedThisPass: string[] = [];

		for (const term of remaining) {
			const termLocale = resolveTermLocale(term);
			const parentReady = !term.parent || slugToId.has(`${termLocale}::${term.parent}`);
			const translationReady = !term.translationOf || termSeedIdMap.has(term.translationOf);

			if (!parentReady || !translationReady) continue;

			const parentId = term.parent ? slugToId.get(`${termLocale}::${term.parent}`) : undefined;
			const translationOf = term.translationOf ? termSeedIdMap.get(term.translationOf) : undefined;

			const termKey = seedTermKey(termLocale, term.slug);
			const existingId = existingTerms.get(termKey);
			if (existingId) {
				if (onConflict === "error") {
					throw new Error(
						`Conflict: taxonomy term "${term.slug}" in "${taxonomyName}" (${termLocale}) already exists`,
					);
				}
				if (onConflict === "update") {
					await termRepo.update(existingId, {
						label: term.label,
						parentId,
						data: term.description ? { description: term.description } : {},
					});
					result.taxonomies.terms++;
				}
				slugToId.set(termKey, existingId);
				if (term.id) termSeedIdMap.set(term.id, existingId);
			} else {
				if (!mayCreate()) return { processed, complete: false };
				const created = await termRepo.create({
					name: taxonomyName,
					slug: term.slug,
					label: term.label,
					parentId,
					data: term.description ? { description: term.description } : undefined,
					locale: termLocale,
					translationOf,
				});
				existingTerms.set(termKey, created.id);
				slugToId.set(termKey, created.id);
				if (term.id) termSeedIdMap.set(term.id, created.id);
				result.taxonomies.terms++;
			}
			processed++;

			processedThisPass.push(term.slug + "::" + termLocale);
		}

		remaining = remaining.filter(
			(term) => !processedThisPass.includes(term.slug + "::" + resolveTermLocale(term)),
		);
		maxPasses--;
	}

	if (remaining.length > 0) {
		console.warn(`Could not process ${remaining.length} terms due to missing parents/translations`);
	}
	return { processed, complete: true };
}

/**
 * Apply byline credits to a content entry.
 * In update mode, clears existing credits even if the seed has none.
 */
async function applyContentBylines(
	bylineRepo: BylineRepository,
	collectionSlug: string,
	contentId: string,
	entry: {
		id: string;
		slug?: string | null;
		bylines?: Array<{ byline: string; roleLabel?: string }>;
	},
	seedBylineIdMap: Map<string, string>,
	isUpdate = false,
): Promise<void> {
	if (!entry.bylines || entry.bylines.length === 0) {
		// In update mode, clear existing bylines when the seed entry has none
		if (isUpdate) {
			await bylineRepo.setContentBylines(collectionSlug, contentId, []);
		}
		return;
	}

	const credits = entry.bylines
		.map((credit) => {
			const bylineId = seedBylineIdMap.get(credit.byline);
			if (!bylineId) return null;
			return {
				bylineId,
				roleLabel: credit.roleLabel ?? null,
			};
		})
		.filter((credit): credit is { bylineId: string; roleLabel: string | null } => Boolean(credit));

	if (credits.length !== entry.bylines.length) {
		console.warn(
			`content.${collectionSlug}.${entry.slug ?? entry.id}: one or more byline refs could not be resolved`,
		);
	}

	// In update mode, always call setContentBylines (even with empty credits)
	// to clear stale assignments when all byline refs fail to resolve.
	// In create mode, only call if there are credits to assign.
	if (credits.length > 0 || isUpdate) {
		await bylineRepo.setContentBylines(collectionSlug, contentId, credits);
	}
}

/**
 * Apply taxonomy term assignments to a content entry.
 * In update mode, clears existing assignments before re-attaching.
 */
/**
 * Create or update a field from a seed.
 *
 * A reference field bound to a relation is storage-less: it persists no column
 * and its edges live in `_emdash_content_references`. Seeds create fields
 * through the registry (not the schema handler that owns the relation
 * lifecycle), so this mirrors the handler — it creates the relation on first
 * insert (field + relation in one transaction) and preserves the
 * server-assigned `validation.relation`/`targetCollection` on re-apply, since a
 * seed's field validation omits them and would otherwise orphan the relation. A
 * reference field with no `targetCollection` cannot form a relation, so it is
 * created column-backed, holding a plain entry id.
 */
async function upsertSeedField(
	db: Kysely<Database>,
	collectionSlug: string,
	field: SeedField,
	existing: Field | null,
	knownRelations: RelationEnds,
): Promise<void> {
	const bound = resolveSeedFieldRelation(collectionSlug, field, knownRelations);

	if (existing) {
		const update = {
			label: field.label,
			type: field.type,
			required: field.required || false,
			unique: field.unique || false,
			searchable: field.searchable || false,
			indexed: field.indexed || false,
			translatable: field.translatable,
			defaultValue: field.defaultValue,
			widget: field.widget,
			options: field.options,
		};

		// A reference field from before relations existed has no relation to
		// preserve, so a seed naming a target binds it the way the admin does
		// rather than leaving it unbound forever.
		if (
			!bound &&
			field.type === "reference" &&
			!existing.validation?.relation &&
			typeof field.validation?.targetCollection === "string"
		) {
			await bindReferenceField(
				db,
				collectionSlug,
				existing,
				{ ...update, validation: field.validation },
				field.validation.targetCollection,
			);
			return;
		}

		// A field naming a relation binds to that one. Otherwise keep whatever
		// relation the field is already bound to: a seed's field validation omits
		// the server-assigned keys and would orphan the relation row.
		const validation = bound
			? { ...field.validation, ...bound }
			: field.type === "reference" && existing.validation?.relation
				? {
						...field.validation,
						relation: existing.validation.relation,
						relationSide: existing.validation.relationSide,
						targetCollection: existing.validation.targetCollection,
					}
				: field.validation;
		const registry = new SchemaRegistry(db);
		await registry.updateField(collectionSlug, field.slug, { ...update, validation });
		return;
	}

	const input = {
		slug: field.slug,
		label: field.label,
		type: field.type,
		required: field.required || false,
		unique: field.unique || false,
		searchable: field.searchable || false,
		indexed: field.indexed || false,
		translatable: field.translatable,
		defaultValue: field.defaultValue,
		validation: field.validation,
		widget: field.widget,
		options: field.options,
	};

	if (bound) {
		const registry = new SchemaRegistry(db);
		await registry.createField(collectionSlug, {
			...input,
			validation: { ...field.validation, ...bound },
		});
		return;
	}

	const targetCollection =
		field.type === "reference" && typeof field.validation?.targetCollection === "string"
			? field.validation.targetCollection
			: undefined;

	if (targetCollection) {
		await withTransaction(db, async (trx) => {
			const relation = await createFieldRelation(
				trx,
				collectionSlug,
				field.slug,
				field.label,
				targetCollection,
				field.validation?.multiple ? null : 1,
			);
			const registry = new SchemaRegistry(trx);
			await registry.createField(collectionSlug, {
				...input,
				validation: {
					...field.validation,
					relation: relation.slug,
					relationSide: "parent" as const,
				},
			});
		});
		return;
	}

	const registry = new SchemaRegistry(db);
	await registry.createField(collectionSlug, input);
}

/**
 * Split resolved content `data` into the plain column data and the reference
 * edge writes. A reference field bound to a relation is storage-less, so its key
 * left in `data` would hit the column writer (and `syncDataColumns` on publish)
 * and throw "no such column". Its `$ref:`-resolved value — a child entry id or
 * an array of them — is captured as an edge write instead, keyed by the field's
 * relation. A reference field with no relation still owns its column, so its
 * resolved id is written there like any other string.
 */
/** One collection's reference fields by slug, read once per collection: the
 * schema phase has finished by the time content is applied. */
function referenceFieldsOf(collection: CollectionWithFields | null): Map<string, Field> {
	return new Map(
		(collection?.fields ?? []).filter((f) => f.type === "reference").map((f) => [f.slug, f]),
	);
}

function splitReferenceFields(
	collectionSlug: string,
	referenceFields: Map<string, Field>,
	data: Record<string, unknown>,
): {
	columnData: Record<string, unknown>;
	edges: Array<{ fieldSlug: string; childIds: string[] }>;
} {
	if (referenceFields.size === 0) return { columnData: data, edges: [] };

	const columnData: Record<string, unknown> = {};
	const edges: Array<{ fieldSlug: string; childIds: string[] }> = [];
	for (const [key, value] of Object.entries(data)) {
		const field = referenceFields.get(key);
		if (!field?.validation?.relation) {
			columnData[key] = value;
			continue;
		}
		const childIds: string[] = [];
		for (const candidate of Array.isArray(value) ? value : [value]) {
			if (typeof candidate !== "string" || candidate.length === 0) continue;
			// `seedIdMap` fills forward-only, so a reference pointing at a collection
			// emitted later in the file arrives here unresolved.
			if (candidate.startsWith("$ref:")) {
				console.warn(
					`content.${collectionSlug}: reference "${candidate}" in field "${key}" did not resolve (not yet created or missing). Skipping.`,
				);
				continue;
			}
			childIds.push(candidate);
		}
		edges.push({ fieldSlug: key, childIds });
	}
	return { columnData, edges };
}

/**
 * Write reference edges for a content entry, replacing any existing set per
 * relation (so re-applying a seed is idempotent). Throws to abort the enclosing
 * transaction if a child entry cannot be resolved — a half-written entry is
 * worse than a failed apply.
 */
async function applyContentReferences(
	trx: Kysely<Database>,
	collectionSlug: string,
	contentId: string,
	edges: Array<{ fieldSlug: string; childIds: string[] }>,
): Promise<void> {
	for (const { fieldSlug, childIds } of edges) {
		const result = await setReferenceSelection(trx, collectionSlug, contentId, fieldSlug, childIds);
		if (!result.success) {
			throw new Error(
				`content.${collectionSlug}: failed to write references for "${contentId}": ${result.error.message}`,
			);
		}
	}
}

async function applyContentTaxonomies(
	db: Kysely<Database>,
	collectionSlug: string,
	contentId: string,
	entry: { taxonomies?: Record<string, string[]> },
	locale: string,
	updateGroup: string | undefined,
	clearedGroups: Set<string>,
): Promise<void> {
	const termRepo = new TaxonomyRepository(db);
	// Assignments are shared by all translations; later translations add to the same set.
	const shouldClear = updateGroup !== undefined && !clearedGroups.has(updateGroup);
	if (shouldClear) {
		await termRepo.clearEntryTerms(collectionSlug, contentId);
		clearedGroups.add(updateGroup);
	}

	if (!entry.taxonomies) {
		// In update mode we may have just deleted rows above; invalidate so
		// hydration doesn't serve stale "has terms" cached value.
		if (shouldClear) {
			const { invalidateTermCache } = await import("../taxonomies/index.js");
			invalidateTermCache();
		}
		return;
	}

	for (const [taxonomyName, termSlugs] of Object.entries(entry.taxonomies)) {
		for (const termSlug of termSlugs) {
			const term = await termRepo.findBySlug(taxonomyName, termSlug, locale);
			if (!term) {
				console.warn(
					`content.${collectionSlug}: taxonomy term "${taxonomyName}/${termSlug}" not found in locale "${locale}". Skipping assignment.`,
				);
				continue;
			}
			await termRepo.attachToEntry(collectionSlug, contentId, term.id);
		}
	}

	// Seed writes directly to content_taxonomies. Clear the cache so
	// the worker lifetime cached "has any term assignments" probe
	// re-runs on the next read.
	const { invalidateTermCache } = await import("../taxonomies/index.js");
	invalidateTermCache();
}

/**
 * Collect menu item rows recursively.
 *
 * When a `SeedMenuItem` carries `id`/`translationOf`, the import resolves the
 * source item's `translation_group` so cross-locale "same nav entry" links
 * survive export → apply. Items without `translationOf` get a fresh group
 * (= their own id).
 */
function collectMenuItems(
	rows: Insertable<MenuItemTable>[],
	menuId: string,
	locale: string,
	items: SeedMenuItem[],
	parentId: string | null,
	startOrder: number,
	seedIdMap: Map<string, string>,
	itemSeedIdMap: Map<string, { id: string; translationGroup: string }>,
): number {
	let count = 0;
	let order = startOrder;

	for (const item of items) {
		const itemId = ulid();
		const itemLocale = item.locale ?? locale;

		// Resolve reference if needed
		let referenceId: string | null = null;
		let referenceCollection: string | null = null;

		if (item.type !== "custom" && item.type !== "taxonomy") {
			const collection =
				item.collection || (item.type === "page" || item.type === "post" ? `${item.type}s` : null);
			if (item.ref) {
				// An unresolved ref stays fully unset: a "collection" item that kept
				// its collection would render as that collection's archive link.
				const resolved = seedIdMap.get(item.ref);
				if (resolved && collection) {
					referenceId = resolved;
					referenceCollection = collection;
				}
			} else {
				referenceCollection = collection;
			}
		}

		let translationGroup = itemId;
		if (item.translationOf) {
			const source = itemSeedIdMap.get(item.translationOf);
			if (source) translationGroup = source.translationGroup;
			else
				console.warn(
					`menu item "${item.label ?? item.url ?? item.ref ?? "(unlabeled)"}" (${itemLocale}): translationOf "${item.translationOf}" not found yet; minting a fresh group.`,
				);
		}

		rows.push({
			id: itemId,
			menu_id: menuId,
			parent_id: parentId,
			sort_order: order,
			type: item.type,
			reference_collection: referenceCollection,
			reference_id: referenceId,
			custom_url: item.url ?? null,
			label: item.label || "",
			title_attr: item.titleAttr ?? null,
			target: item.target ?? null,
			css_classes: item.cssClasses ?? null,
			created_at: new Date().toISOString(),
			locale: itemLocale,
			translation_group: translationGroup,
		});

		if (item.id) itemSeedIdMap.set(item.id, { id: itemId, translationGroup });

		count++;
		order++;

		if (item.children && item.children.length > 0) {
			const childCount = collectMenuItems(
				rows,
				menuId,
				itemLocale,
				item.children,
				itemId,
				0,
				seedIdMap,
				itemSeedIdMap,
			);
			count += childCount;
		}
	}

	return count;
}

/**
 * Build a widget row
 */
function createSeedWidgetRow(
	areaId: string,
	widget: SeedWidget,
	sortOrder: number,
): Insertable<WidgetTable> {
	return {
		id: ulid(),
		area_id: areaId,
		sort_order: sortOrder,
		type: widget.type,
		title: widget.title ?? null,
		// `widget.content` is Portable Text for content-type widgets;
		// for other widget kinds it's null.
		content: widget.content ? JSON.stringify(widget.content) : null,
		menu_name: widget.menuName ?? null,
		component_id: widget.componentId ?? null,
		component_props: widget.props ? JSON.stringify(widget.props) : null,
	};
}

/**
 * Context for media resolution during seed application
 */
interface MediaContext {
	db: Kysely<Database>;
	storage: Storage | null;
	skipMediaDownload: boolean;
	mediaBasePath?: string;
	mediaFiles?: Record<string, string>;
	mediaCache: Map<string, MediaValue>;
	budget: SeedBudget | null;
}

/**
 * Type guard for $media reference
 */
function isSeedMediaReference(value: unknown): value is SeedMediaReference {
	if (typeof value !== "object" || value === null || !("$media" in value)) {
		return false;
	}
	const media = (value as Record<string, unknown>).$media;
	return (
		typeof media === "object" &&
		media !== null &&
		(("url" in media && typeof media.url === "string") ||
			("file" in media && typeof media.file === "string"))
	);
}

/**
 * Resolve $ref: and $media references in content data
 */
async function resolveReferences(
	data: Record<string, unknown>,
	seedIdMap: Map<string, string>,
	mediaContext: MediaContext,
	result: SeedApplyResult,
): Promise<Record<string, unknown>> {
	const resolved: Record<string, unknown> = {};

	for (const [key, value] of Object.entries(data)) {
		resolved[key] = await resolveValue(value, seedIdMap, mediaContext, result);
	}

	return resolved;
}

/**
 * Resolve a single value recursively
 */
async function resolveValue(
	value: unknown,
	seedIdMap: Map<string, string>,
	mediaContext: MediaContext,
	result: SeedApplyResult,
): Promise<unknown> {
	// Handle $ref: syntax
	if (typeof value === "string" && value.startsWith("$ref:")) {
		const seedId = value.slice(5);
		return seedIdMap.get(seedId) ?? value; // Return unresolved if not found
	}

	// Handle $media syntax
	if (isSeedMediaReference(value)) {
		const media = await resolveMedia(value, mediaContext, result);
		if (!media || value.darkVariant == null) return media;
		const darkVariant = await resolveValue(value.darkVariant, seedIdMap, mediaContext, result);
		if (isRecord(darkVariant) && typeof darkVariant.id === "string") {
			return { ...media, darkVariant };
		}
		console.warn("  ⚠️ Skipping darkVariant that did not resolve to a media value");
		return media;
	}

	// Handle arrays
	if (Array.isArray(value)) {
		return Promise.all(value.map((item) => resolveValue(item, seedIdMap, mediaContext, result)));
	}

	// Handle objects recursively
	if (typeof value === "object" && value !== null) {
		const resolved: Record<string, unknown> = {};
		for (const [k, v] of Object.entries(value)) {
			resolved[k] = await resolveValue(v, seedIdMap, mediaContext, result);
		}
		// Site components and other readers of saved blocks expect `asset._ref`/`asset.url`, not the MediaValue that `$media` yields.
		if (resolved._type === "gallery" && Array.isArray(resolved.images)) {
			resolved.images = sanitizeGalleryImages(resolved.images, ulid);
		} else if (
			resolved._type === "image" &&
			"asset" in value &&
			isSeedMediaReference(value.asset)
		) {
			// Merged over the block because the gallery image shape drops image-block fields such as `alignment`.
			const [image] = sanitizeGalleryImages([resolved], ulid);
			if (image) Object.assign(resolved, image);
		}
		if (
			resolved._type === "image" &&
			"darkVariant" in value &&
			typeof value.darkVariant === "object" &&
			value.darkVariant !== null &&
			"asset" in value.darkVariant &&
			isSeedMediaReference(value.darkVariant.asset)
		) {
			const darkVariant = sanitizeImageDarkVariant(resolved.darkVariant);
			if (darkVariant) resolved.darkVariant = darkVariant;
			else delete resolved.darkVariant;
		}
		return resolved;
	}

	return value;
}

/**
 * Resolve a seeded byline avatar to a `media` row id. The file is assumed to
 * already exist in storage (the caller supplies its `storageKey`), so nothing
 * is downloaded or uploaded.
 *
 * Idempotent: if a media row with the same `storageKey` already exists it is
 * reused rather than duplicated, so re-applying a seed in `update` mode does
 * not leak rows. `created` reports whether a new row was inserted, so the
 * caller can both account for it and delete it if the subsequent byline write
 * fails (the only cross-dialect way to avoid an orphan — `withTransaction`
 * is a no-op on D1).
 */
async function resolveSeedBylineAvatar(
	db: Kysely<Database>,
	avatar: SeedBylineAvatar,
): Promise<{ id: string; created: boolean }> {
	// `media.storage_key` has no unique constraint, so order deterministically
	// to reuse the same row across runs if duplicates already exist. (Concurrent
	// seed applies against one DB are out of scope; seeding is a single-shot
	// init operation.)
	const existing = await db
		.selectFrom("media")
		.select("id")
		.where("storage_key", "=", avatar.storageKey)
		.orderBy("id", "asc")
		.executeTakeFirst();
	if (existing) return { id: existing.id, created: false };

	const basename = avatar.storageKey.split("/").pop();
	const filename =
		avatar.filename ?? (basename && basename.length > 0 ? basename : avatar.storageKey);
	const created = await new MediaRepository(db).create({
		filename,
		mimeType: avatar.mimeType ?? "image/jpeg",
		storageKey: avatar.storageKey,
		alt: avatar.alt,
		width: avatar.width,
		height: avatar.height,
		status: "ready",
	});
	return { id: created.id, created: true };
}

/**
 * Delete a media row by id. Best-effort cleanup for a failed byline write: a
 * failure here must not mask the original error that triggered the cleanup, so
 * it is logged and swallowed rather than thrown.
 */
async function deleteMediaRow(db: Kysely<Database>, id: string): Promise<void> {
	try {
		await db.deleteFrom("media").where("id", "=", id).execute();
	} catch (error) {
		console.warn(`[seed] failed to clean up orphaned avatar media ${id}:`, error);
	}
}

/**
 * Resolve a $media reference by reading or downloading and uploading the media
 */
async function resolveMedia(
	ref: SeedMediaReference,
	ctx: MediaContext,
	result: SeedApplyResult,
): Promise<MediaValue | null> {
	const { alt, filename, caption, libraryCaption } = ref.$media;
	const url = ref.$media.url ?? undefined;
	const file = ref.$media.file ?? undefined;
	const source = file ?? url;
	const cacheKey = file === undefined ? `url:${url}` : `file:${file}`;
	if ((file !== undefined && url !== undefined) || !source) {
		console.warn("  ⚠️ $media requires exactly one non-empty url or file");
		result.media.skipped++;
		return null;
	}

	// Check cache first. The cached caption is the library default; a reference's
	// caption is only an override for the content value being resolved.
	const cached = ctx.mediaCache.get(cacheKey);
	if (cached) {
		result.media.skipped++;
		return {
			...cached,
			alt: alt ?? cached.alt,
			caption: caption ?? cached.caption,
		};
	}

	// When skipMediaDownload is set, resolve $media to an external URL reference
	// without downloading or storing anything. Used by playground mode.
	if (ctx.skipMediaDownload) {
		if (file !== undefined) {
			console.warn(`Skipping local $media file (skipMediaDownload is enabled): ${file}`);
			result.media.skipped++;
			return null;
		}
		const defaultCaption = libraryCaption ?? undefined;
		const mediaValue: MediaValue = {
			provider: "external",
			id: ulid(),
			src: source,
			alt: alt ?? undefined,
			caption: caption ?? defaultCaption,
			filename: filename ?? undefined,
		};
		ctx.mediaCache.set(cacheKey, { ...mediaValue, caption: defaultCaption });
		result.media.skipped++;
		return mediaValue;
	}

	// Storage is required for $media resolution
	if (!ctx.storage) {
		console.warn(`Skipping $media reference (no storage configured): ${source}`);
		result.media.skipped++;
		return null;
	}

	try {
		let body: Uint8Array;
		let contentType: string;
		let ext: string;
		let sourceFilename: string;
		if (file !== undefined) {
			const { basename, extname } = await import("node:path");
			ctx.budget?.countMediaDownload();
			if (ctx.mediaFiles && Object.hasOwn(ctx.mediaFiles, file)) {
				const binary = atob(ctx.mediaFiles[file]);
				body = new Uint8Array(binary.length);
				for (let i = 0; i < binary.length; i++) body[i] = binary.charCodeAt(i);
			} else {
				if (!ctx.mediaBasePath) {
					throw new Error("$media.file requires mediaBasePath");
				}
				const { readFile, realpath } = await import("node:fs/promises");
				const { isAbsolute, relative, resolve, sep } = await import("node:path");
				const base = await realpath(ctx.mediaBasePath);
				const withinBase = (target: string) => {
					const path = relative(base, target);
					return path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path);
				};
				const target = resolve(base, file);
				if (isAbsolute(file) || !withinBase(target)) {
					throw new Error("$media.file must be relative to and remain within mediaBasePath");
				}
				const realTarget = await realpath(target);
				if (!withinBase(realTarget)) {
					throw new Error("$media.file must remain within mediaBasePath after resolving symlinks");
				}
				body = new Uint8Array(await readFile(realTarget));
			}
			contentType = mime.getType(file) || "application/octet-stream";
			ext = getExtensionFromContentType(contentType) || extname(file) || ".bin";
			sourceFilename = basename(file);
		} else {
			// ssrfSafeFetch also validates redirect targets.
			validateExternalUrl(source);
			console.log(`  📥 Downloading: ${url}`);
			ctx.budget?.countMediaDownload();
			const response = await ssrfSafeFetch(source, {
				headers: { "User-Agent": "EmDash-CMS/1.0" },
			});
			if (!response.ok) {
				console.warn(`  ⚠️ Failed to download ${url}: ${response.status}`);
				result.media.skipped++;
				return null;
			}
			contentType = response.headers.get("content-type") || "application/octet-stream";
			ext = getExtensionFromContentType(contentType) || getExtensionFromUrl(source) || ".bin";
			body = new Uint8Array(await response.arrayBuffer());
			sourceFilename = generateFilename(source, ext);
		}

		// Deduplicate by content hash so re-running a seed does not mint a
		// fresh media row for a file that already exists in the library.
		const contentHash = await computeContentHash(body);
		const mediaRepo = new MediaRepository(ctx.db);
		const existing = await mediaRepo.findByContentHash(contentHash);
		if (existing) {
			const mediaValue: MediaValue = {
				provider: "local",
				id: existing.id,
				alt: alt ?? existing.alt ?? undefined,
				caption: caption ?? existing.caption ?? undefined,
				width: existing.width ?? undefined,
				height: existing.height ?? undefined,
				mimeType: existing.mimeType,
				filename: existing.filename,
				meta: { storageKey: existing.storageKey },
			};
			ctx.mediaCache.set(cacheKey, { ...mediaValue, caption: existing.caption ?? undefined });
			result.media.skipped++;
			console.log(`  ✅ Reused: ${existing.filename}`);
			return mediaValue;
		}

		// Generate filename and storage key
		const storageId = ulid();
		const finalFilename = filename || sourceFilename;
		const storageKey = `${storageId}${ext}`;

		// Get image dimensions if it's an image
		let width: number | undefined;
		let height: number | undefined;
		if (contentType.startsWith("image/")) {
			const dimensions = getImageDimensions(body);
			width = dimensions?.width;
			height = dimensions?.height;
		}

		// Upload to storage
		await ctx.storage.upload({
			key: storageKey,
			body,
			contentType,
		});

		// Create media record
		const media = await mediaRepo.create({
			filename: finalFilename,
			mimeType: contentType,
			size: body.length,
			width,
			height,
			alt,
			caption: (libraryCaption === undefined ? caption : libraryCaption) ?? undefined,
			storageKey,
			contentHash,
			status: "ready",
		});

		// Create the MediaValue - only store id, URL is built at runtime by EmDashMedia
		const mediaValue: MediaValue = {
			provider: "local",
			id: media.id,
			alt: alt ?? undefined,
			caption: caption ?? media.caption ?? undefined,
			width,
			height,
			mimeType: contentType,
			filename: finalFilename,
			meta: { storageKey },
		};

		// Cache the library default for reuse; this reference may have a per-use override.
		ctx.mediaCache.set(cacheKey, {
			...mediaValue,
			caption: media.caption ?? undefined,
		});
		result.media.created++;

		console.log(`  ✅ Uploaded: ${finalFilename}`);
		return mediaValue;
	} catch (error) {
		console.warn(
			`  ⚠️ Error processing $media ${source}:`,
			error instanceof Error ? error.message : error,
		);
		result.media.skipped++;
		return null;
	}
}

/**
 * Get file extension from content type
 */
function getExtensionFromContentType(contentType: string): string | null {
	// Handle content-type with parameters like "image/jpeg; charset=utf-8"
	const baseMime = contentType.split(";")[0].trim();
	const ext = mime.getExtension(baseMime);
	return ext ? `.${ext}` : null;
}

/**
 * Get file extension from URL
 */
function getExtensionFromUrl(url: string): string | null {
	try {
		const pathname = new URL(url).pathname;
		const match = pathname.match(FILE_EXTENSION_PATTERN);
		return match ? `.${match[1]}` : null;
	} catch {
		return null;
	}
}

/**
 * Generate a filename from URL
 */
function generateFilename(url: string, ext: string): string {
	try {
		const pathname = new URL(url).pathname;
		const basename = pathname.split("/").pop() || "media";
		// Remove any existing extension and query params
		const name = basename.replace(EXTENSION_PATTERN, "").replace(QUERY_PARAM_PATTERN, "");
		// Sanitize: only alphanumeric, dash, underscore
		const sanitized = name.replace(SANITIZE_PATTERN, "-").replace(MULTIPLE_HYPHENS_PATTERN, "-");
		return `${sanitized || "media"}${ext}`;
	} catch {
		return `media${ext}`;
	}
}

/**
 * Get image dimensions from buffer using image-size.
 * Supports PNG, JPEG, GIF, WebP, AVIF, SVG, TIFF, and more.
 */
function getImageDimensions(buffer: Uint8Array): { width: number; height: number } | null {
	try {
		const result = imageSize(buffer);
		if (result.width != null && result.height != null) {
			return { width: result.width, height: result.height };
		}
		return null;
	} catch {
		return null;
	}
}
