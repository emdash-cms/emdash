import { generateSlug } from "@emdash-cms/internal-utils/generate-slug";
import { sql, type Kysely, type RawBuilder, type Selectable, type SqlBool } from "kysely";
import { ulid } from "ulidx";

import { getLocaleCandidates, getLocaleChainRank, getLocaleRank } from "../../i18n/config.js";
import { localeMatches, localeOrder } from "../../i18n/query.js";
import {
	invalidateTaxonomyAssignmentsObjectCache,
	invalidateTaxonomyObjectCache,
} from "../../object-cache/index.js";
import { hasRoomNotifier, notifyEntryGroups } from "../../rooms/notifications.js";
import { chunks, SQL_BATCH_SIZE } from "../../utils/chunks.js";
import { withTransaction } from "../transaction.js";
import type { Database, TaxonomyTable } from "../types.js";
import { validateIdentifier } from "../validate.js";

/** A member of one sibling group and the position it currently holds. */
export interface SiblingPosition {
	group: string;
	position: number;
}

/**
 * Translation groups per reorder `UPDATE`. Each costs three bound parameters —
 * a CASE `WHEN`/`THEN` pair plus one slot in the `IN` list — which keeps a
 * statement inside D1's 100-parameter ceiling.
 */
const GROUPS_PER_UPDATE = 32;
/** Rows per `content_taxonomies` insert. Each row binds three parameters. */
const ASSIGNMENTS_PER_INSERT = 32;
const NUMERIC_SUFFIX_PATTERN = /^\d+$/;

type SqlCondition = RawBuilder<SqlBool>;

/** Holds while the entry is a draft, not in Trash, by `authorId`. */
function draftByCondition(collection: string, entryId: string, authorId: string): SqlCondition {
	validateIdentifier(collection, "collection type");
	return sql<SqlBool>`EXISTS (SELECT 1 FROM ${sql.ref(`ec_${collection}`)} WHERE id = ${entryId} AND status = 'draft' AND author_id = ${authorId} AND deleted_at IS NULL)`;
}

/** Deal the listed groups back out over the slots they hold, in the order given. */
function permuteWithinSlots(
	listed: readonly string[],
	occupied: readonly number[],
): Map<string, number> {
	const slots = occupied.toSorted((a, b) => a - b);
	const target = new Map<string, number>();
	listed.forEach((group, index) => {
		const position = slots[index];
		if (position !== undefined) target.set(group, position);
	});
	return target;
}

/**
 * Renumber a whole sibling group 0..n-1, with the listed groups in the order
 * given and every other member left in the place it already held.
 *
 * Works off each member's index in the sequence rather than its stored value,
 * which is what lets it resolve positions that tie. The sort is stable, so
 * tied members keep the order `siblings` arrives in — deterministic, but a
 * listing that mixes locales breaks a tie on whichever locale's label sorts
 * first, not on the order any one caller rendered.
 */
function renumberSiblings(
	listed: readonly string[],
	siblings: readonly SiblingPosition[],
): Map<string, number> {
	const sequence = siblings.toSorted((a, b) => a.position - b.position);
	const wanted = new Set(listed);
	const target = new Map<string, number>();
	let next = 0;
	sequence.forEach(({ group }, index) => {
		const replacement = wanted.has(group) ? listed[next++] : undefined;
		target.set(replacement ?? group, index);
	});
	return target;
}

export interface Taxonomy {
	id: string;
	name: string;
	slug: string;
	label: string;
	parentId: string | null;
	data: Record<string, unknown> | null;
	locale: string;
	translationGroup: string | null;
	/**
	 * Position among siblings. Shared by every row of a `translation_group` —
	 * a term sits in the same place in every locale it is translated into.
	 */
	sortOrder: number;
}

export interface CreateTaxonomyInput {
	name: string;
	slug: string;
	label: string;
	parentId?: string;
	data?: Record<string, unknown>;
	/** Omit to let the DB default (current value: 'en') apply. Higher layers
	 * resolve the locale from the request context / i18n config. */
	locale?: string;
	/** When set, links the new term into the source term's translation_group. */
	translationOf?: string;
}

export interface UpdateTaxonomyInput {
	slug?: string;
	label?: string;
	parentId?: string | null;
	data?: Record<string, unknown>;
}

export interface FindOptions {
	parentId?: string | null;
	locale?: string;
}

export interface TaxonomyManualPageCursor {
	sortOrder: number;
	label: string;
	id: string;
}

export interface TaxonomyPageOptions extends FindOptions {
	cursor?: TaxonomyManualPageCursor;
	limit?: number;
}

export interface TaxonomyPage {
	items: Taxonomy[];
	hasMore: boolean;
}

export interface TaxonomyAssignmentTranslation {
	id: string;
	slug: string;
	locale: string;
}

export interface TaxonomyAssignmentResolution {
	translationGroup: string;
	term: Taxonomy | null;
	availableLocales: string[];
	translations: TaxonomyAssignmentTranslation[];
}

/**
 * Taxonomy repository for categories, tags, and other classification.
 *
 * Terms are per-locale. Translations of the same term share a `translation_group`
 * ULID. `content_taxonomies` stores translation_groups on both sides so a single
 * association spans every locale of a post and term.
 *
 * Strict lookup methods use only the locale callers supply. The explicitly
 * resolved methods accept both the preferred and default locales so their
 * fallback policy stays visible at the call site.
 *
 * `sort_order` is per translation_group, not per row: every row sharing a
 * translation_group carries the same value, so a term holds one position across
 * all its locales. Sibling groups are keyed on the raw `parent_id` column, which
 * is locale-agnostic for the same reason (it stores the parent's
 * translation_group). Writes must preserve both invariants.
 */
export class TaxonomyRepository {
	constructor(private db: Kysely<Database>) {}

	/**
	 * Create a new taxonomy term. When `translationOf` is set the new row joins
	 * the source term's translation_group; otherwise a fresh group is minted
	 * (matching the migration backfill pattern `translation_group = id`).
	 */
	async create(input: CreateTaxonomyInput): Promise<Taxonomy> {
		const id = ulid();

		// Empty-string parentId counts as omitted. Higher layers also normalize
		// this — see handleTermCreate / handleTermUpdate.
		// `parent_id` stores the parent's locale-agnostic translation_group (not a
		// row id), mirroring content_taxonomies.taxonomy_id, so a child stays
		// nested in every locale's tree. resolveTranslationGroup accepts either a
		// row id or an already-resolved group, so this is idempotent.
		const parentInput = input.parentId === "" ? undefined : input.parentId;
		let parentId = parentInput ? await this.resolveParentRef(parentInput) : null;

		let translationGroup = id;
		let sortOrder: number | null = null;
		let movesGroup = false;
		if (input.translationOf) {
			const source = await this.findById(input.translationOf);
			if (source?.translationGroup) translationGroup = source.translationGroup;
			// A translation is the same term in another locale, so it takes the
			// group's parent and position. Naming a different parent moves the whole
			// group there, as an update through any locale does, and appends it to
			// the siblings it lands among.
			if (source && (parentInput === undefined || source.parentId === parentId)) {
				parentId = source.parentId;
				sortOrder = source.sortOrder;
			} else if (source) {
				movesGroup = true;
			}
		}
		sortOrder ??= await this.nextSortOrder(input.name, parentId);

		await withTransaction(this.db, async (trx) => {
			await trx
				.insertInto("taxonomies")
				.values({
					id,
					name: input.name,
					slug: input.slug,
					label: input.label,
					parent_id: parentId,
					data: input.data ? JSON.stringify(input.data) : null,
					sort_order: sortOrder,
					// When omitted, the DB DEFAULT 'en' is used — keeps behaviour
					// consistent with ContentRepository and lets higher layers
					// supply an explicit locale from request context.
					...(input.locale !== undefined ? { locale: input.locale } : {}),
					translation_group: translationGroup,
				})
				.execute();
			if (movesGroup) {
				await trx
					.updateTable("taxonomies")
					.set({ parent_id: parentId, sort_order: sortOrder })
					.where("translation_group", "=", translationGroup)
					.execute();
			}
		});

		invalidateTaxonomyObjectCache();

		const taxonomy = await this.findById(id);
		if (!taxonomy) throw new Error("Failed to create taxonomy");
		return taxonomy;
	}

	async findById(id: string): Promise<Taxonomy | null> {
		const row = await this.db
			.selectFrom("taxonomies")
			.selectAll()
			.where("id", "=", id)
			.executeTakeFirst();
		return row ? this.rowToTaxonomy(row) : null;
	}

	/** Resolve either a locale row id or a locale-agnostic translation group. */
	async findByIdOrTranslationGroup(id: string): Promise<Taxonomy | null> {
		const row = await this.db
			.selectFrom("taxonomies")
			.selectAll()
			.where((eb) => eb.or([eb("id", "=", id), eb("translation_group", "=", id)]))
			.orderBy("locale", "asc")
			.orderBy("id", "asc")
			.executeTakeFirst();
		return row ? this.rowToTaxonomy(row) : null;
	}

	/**
	 * Find a term by (name, slug). When `locale` is provided, filter by it.
	 * When omitted, returns the lowest-locale-code match (deterministic across
	 * calls). Mirrors `ContentRepository.findBySlug`.
	 */
	async findBySlug(name: string, slug: string, locale?: string): Promise<Taxonomy | null> {
		let query = this.db
			.selectFrom("taxonomies")
			.selectAll()
			.where("name", "=", name)
			.where("slug", "=", slug);
		if (locale !== undefined) query = query.where(localeMatches("locale", locale));
		const row = await query
			.orderBy(locale !== undefined ? localeOrder("locale", locale) : "locale", "asc")
			.orderBy("id", "asc")
			.executeTakeFirst();
		return row ? this.rowToTaxonomy(row) : null;
	}

	/** Generate a locale-scoped term slug, adding a numeric suffix when needed. */
	async generateUniqueSlug(name: string, text: string, locale?: string): Promise<string> {
		const baseSlug = generateSlug(text);
		const prefix = `${baseSlug}-`;
		// A prefix comparison rather than LIKE: D1 rejects LIKE patterns over 50 bytes.
		let query = this.db
			.selectFrom("taxonomies")
			.select("slug")
			.where("name", "=", name)
			.where((eb) =>
				eb.or([
					eb("slug", "=", baseSlug),
					sql<SqlBool>`substr(slug, 1, length(${prefix})) = ${prefix}`,
				]),
			);
		if (locale !== undefined) query = query.where(localeMatches("locale", locale));
		const candidates = await query.execute();
		if (!candidates.some((candidate) => candidate.slug === baseSlug)) return baseSlug;

		let maxSuffix = 0;
		for (const candidate of candidates) {
			if (!candidate.slug.startsWith(prefix)) continue;
			const suffix = candidate.slug.slice(prefix.length);
			if (!NUMERIC_SUFFIX_PATTERN.test(suffix)) continue;
			maxSuffix = Math.max(maxSuffix, Number.parseInt(suffix, 10));
		}
		return `${baseSlug}-${maxSuffix + 1}`;
	}

	/**
	 * Get all terms for a taxonomy (e.g., all categories).
	 *
	 * `sort_order` carries the manual order set from the admin; it is 0 for
	 * terms nobody has reordered, so an untouched taxonomy still comes back
	 * alphabetically. `id asc` is a stable tiebreaker for terms that share both
	 * values. Without it the SQL ordering is implementation-defined when they match.
	 */
	async findByName(name: string, options: FindOptions = {}): Promise<Taxonomy[]> {
		let query = this.db
			.selectFrom("taxonomies")
			.selectAll()
			.where("name", "=", name)
			.orderBy("sort_order", "asc")
			.orderBy("label", "asc")
			.orderBy("id", "asc");

		if (options.locale !== undefined) query = query.where(localeMatches("locale", options.locale));

		if (options.parentId !== undefined) {
			if (options.parentId === null) {
				query = query.where("parent_id", "is", null);
			} else {
				query = query.where("parent_id", "=", options.parentId);
			}
		}

		const rows = await query.execute();
		return rows.map((row) => this.rowToTaxonomy(row));
	}

	async findByNameResolved(
		name: string,
		locale: string,
		defaultLocale: string,
	): Promise<Taxonomy[]> {
		const locales = [...new Set([locale, defaultLocale])];
		const rows = await this.db
			.selectFrom("taxonomies")
			.selectAll()
			.where("name", "=", name)
			.where((eb) => eb.or(locales.map((candidate) => localeMatches("locale", candidate))))
			.orderBy("sort_order", "asc")
			.orderBy("label", "asc")
			.orderBy("id", "asc")
			.execute();

		const selected = new Map<string, Taxonomy>();
		for (const row of rows) {
			const term = this.rowToTaxonomy(row);
			const group = term.translationGroup ?? term.id;
			const current = selected.get(group);
			if (
				!current ||
				getLocaleChainRank(term.locale, [locale, defaultLocale]) <
					getLocaleChainRank(current.locale, [locale, defaultLocale])
			) {
				selected.set(group, term);
			}
		}
		return [...selected.values()].toSorted(
			(a, b) =>
				a.sortOrder - b.sortOrder || a.label.localeCompare(b.label) || a.id.localeCompare(b.id),
		);
	}

	async findPageByName(name: string, options: TaxonomyPageOptions = {}): Promise<TaxonomyPage> {
		const limit = Math.max(1, Math.min(options.limit ?? 50, 100));
		let query = this.db.selectFrom("taxonomies").selectAll().where("name", "=", name);

		if (options.locale !== undefined) query = query.where(localeMatches("locale", options.locale));

		if (options.parentId !== undefined) {
			query =
				options.parentId === null
					? query.where("parent_id", "is", null)
					: query.where("parent_id", "=", options.parentId);
		}

		if (options.cursor) {
			const cursor = options.cursor;
			query = query.where((eb) =>
				eb.or([
					eb("sort_order", ">", cursor.sortOrder),
					eb.and([eb("sort_order", "=", cursor.sortOrder), eb("label", ">", cursor.label)]),
					eb.and([
						eb("sort_order", "=", cursor.sortOrder),
						eb("label", "=", cursor.label),
						eb("id", ">", cursor.id),
					]),
				]),
			);
		}
		query = query.orderBy("sort_order", "asc").orderBy("label", "asc").orderBy("id", "asc");

		const rows = await query.limit(limit + 1).execute();
		return {
			items: rows.slice(0, limit).map((row) => this.rowToTaxonomy(row)),
			hasMore: rows.length > limit,
		};
	}

	/**
	 * Children of a term. Accepts a term id OR a translation_group and resolves
	 * to the group, since `parent_id` stores the parent's translation_group.
	 * Pass `locale` to scope to one locale's tree (children share the parent's
	 * group across locales); omit it to find children in every locale (used to
	 * block deletes that would orphan a sibling translation's subtree).
	 */
	async findChildren(parentIdOrGroup: string, locale?: string): Promise<Taxonomy[]> {
		const group = await this.resolveTranslationGroup(parentIdOrGroup);
		if (!group) return [];

		let query = this.db
			.selectFrom("taxonomies")
			.selectAll()
			.where("parent_id", "=", group)
			.orderBy("sort_order", "asc")
			.orderBy("label", "asc")
			.orderBy("id", "asc");
		if (locale !== undefined) query = query.where(localeMatches("locale", locale));

		const rows = await query.execute();
		return rows.map((row) => this.rowToTaxonomy(row));
	}

	/**
	 * Every translation sibling of a term (including itself), identified by
	 * their shared `translation_group`.
	 */
	async findTranslations(translationGroup: string): Promise<Taxonomy[]> {
		const rows = await this.db
			.selectFrom("taxonomies")
			.selectAll()
			.where("translation_group", "=", translationGroup)
			.orderBy("locale", "asc")
			.execute();
		return rows.map((row) => this.rowToTaxonomy(row));
	}

	async update(id: string, input: UpdateTaxonomyInput): Promise<Taxonomy | null> {
		const existing = await this.findById(id);
		if (!existing) return null;

		// Per-row display fields. `parent_id` and `sort_order` are not here: both
		// belong to the translation_group and are written across it below.
		const updates: Record<string, unknown> = {};
		if (input.slug !== undefined) updates.slug = input.slug;
		if (input.label !== undefined) updates.label = input.label;
		if (input.data !== undefined) updates.data = JSON.stringify(input.data);

		const group: { parent_id?: string | null; sort_order?: number } = {};
		if (input.parentId !== undefined) {
			// Defense in depth: empty-string parentId means null (no parent).
			// Otherwise persist the parent's translation_group (locale-agnostic),
			// matching create() — see the note there.
			const parentId =
				input.parentId === "" || input.parentId === null
					? null
					: await this.resolveParentRef(input.parentId);

			if (parentId !== existing.parentId) {
				group.parent_id = parentId;
				// A position only means anything within one sibling group, so a term
				// that changes parent is appended to the group it lands in.
				group.sort_order = await this.nextSortOrder(existing.name, parentId);
			} else if (
				await this.groupHasOtherParent(existing.translationGroup ?? existing.id, parentId)
			) {
				// Other locales of the term sit elsewhere; bring them to this row's
				// parent and position.
				group.parent_id = parentId;
				group.sort_order = existing.sortOrder;
			}
		}

		const hasRowUpdates = Object.keys(updates).length > 0;
		const hasGroupUpdates = Object.keys(group).length > 0;
		if (hasRowUpdates || hasGroupUpdates) {
			await withTransaction(this.db, async (trx) => {
				if (hasRowUpdates) {
					await trx.updateTable("taxonomies").set(updates).where("id", "=", id).execute();
				}
				if (hasGroupUpdates) {
					await trx
						.updateTable("taxonomies")
						.set(group)
						.where("translation_group", "=", existing.translationGroup ?? existing.id)
						.execute();
				}
			});
			invalidateTaxonomyObjectCache();
		}

		return this.findById(id);
	}

	/**
	 * Move `groups` (translation_groups, in the desired order) into the positions
	 * those same groups already occupy, leaving every other member of the sibling
	 * group where it is.
	 *
	 * `groups` may be a subset: a locale renders only the terms translated into
	 * it, so an admin in `fr` often cannot name every member. A group left out
	 * keeps its place, which is also what makes a stale list harmless.
	 *
	 * `siblings` is every member of the group with the position it holds, in a
	 * listing's order — tied positions are resolved by that order, so pass it as
	 * read. Groups already at their target are skipped, so one swap rewrites two
	 * groups rather than the whole list.
	 */
	async reorder(groups: string[], siblings: readonly SiblingPosition[]): Promise<void> {
		const current = new Map(siblings.map(({ group, position }) => [group, position]));

		const listed: string[] = [];
		const occupied: number[] = [];
		for (const group of groups) {
			const position = current.get(group);
			if (position === undefined) continue;
			listed.push(group);
			occupied.push(position);
		}
		if (listed.length === 0) return;

		// Tied positions have no distinct order to permute into, so the requested
		// one would be dropped without a word. Renumbering is the only way to
		// honour it, and it repairs the tie on the way through.
		const target =
			new Set(occupied).size === occupied.length
				? permuteWithinSlots(listed, occupied)
				: renumberSiblings(listed, siblings);

		const changed = [...target].filter(([group, position]) => current.get(group) !== position);
		if (changed.length === 0) return;

		await this.applyPositions(changed);

		invalidateTaxonomyObjectCache();
	}

	/**
	 * Write one position per translation_group, GROUPS_PER_UPDATE at a time so
	 * each statement stays inside D1's parameter ceiling.
	 *
	 * D1 has no transactions — `withTransaction` runs its callback bare there —
	 * so a chunk is the unit that can't tear. A reorder spanning several chunks
	 * can, and leaves ties, which the next reorder renumbers away.
	 */
	private async applyPositions(positions: readonly (readonly [string, number])[]): Promise<void> {
		for (let index = 0; index < positions.length; index += GROUPS_PER_UPDATE) {
			const chunk = positions.slice(index, index + GROUPS_PER_UPDATE);
			// The CAST types the bound position. Postgres resolves a CASE whose THEN
			// arms are all untyped parameters to text, then refuses to assign text to
			// an integer column.
			const arms = sql.join(
				chunk.map(([group, position]) => sql`WHEN ${group} THEN CAST(${position} AS INTEGER)`),
				sql` `,
			);
			const keys = sql.join(chunk.map(([group]) => sql`${group}`));
			await sql`
				UPDATE taxonomies
				SET sort_order = CASE translation_group ${arms} END
				WHERE translation_group IN (${keys})
			`.execute(this.db);
		}
	}

	/**
	 * Position for a term joining a sibling group: one past the last member, or
	 * 0 when the group is empty.
	 *
	 * Bounds are taken across every locale because a position belongs to the
	 * translation_group, not to a row — a term translated into only one locale
	 * still occupies its slot for all of them.
	 */
	private async nextSortOrder(name: string, parentId: string | null): Promise<number> {
		let query = this.db
			.selectFrom("taxonomies")
			.select((eb) => eb.fn.max("sort_order").as("max"))
			.where("name", "=", name);
		query =
			parentId === null
				? query.where("parent_id", "is", null)
				: query.where("parent_id", "=", parentId);

		const bounds = await query.executeTakeFirst();
		// Null only when the group is empty.
		if (!bounds || bounds.max === null) return 0;
		return bounds.max + 1;
	}

	/** Whether any row of `translationGroup` has a parent other than `parentId`. */
	private async groupHasOtherParent(
		translationGroup: string,
		parentId: string | null,
	): Promise<boolean> {
		const row = await this.db
			.selectFrom("taxonomies")
			.select("id")
			.where("translation_group", "=", translationGroup)
			.where((eb) =>
				parentId === null
					? eb("parent_id", "is not", null)
					: eb.or([eb("parent_id", "is", null), eb("parent_id", "!=", parentId)]),
			)
			.executeTakeFirst();
		return row !== undefined;
	}

	async delete(id: string): Promise<boolean> {
		const term = await this.findById(id);
		if (!term) return false;

		// When deleting the last translation of a group the pivot rows that
		// reference that translation_group become orphaned — purge them.
		let unassigned: { collection: string; entry_id: string }[] = [];
		if (term.translationGroup) {
			const siblings = await this.db
				.selectFrom("taxonomies")
				.select("id")
				.where("translation_group", "=", term.translationGroup)
				.where("id", "!=", id)
				.execute();
			if (siblings.length === 0) {
				if (hasRoomNotifier()) {
					// Only a collection that still exists has a table to find the entries in.
					unassigned = await this.db
						.selectFrom("content_taxonomies")
						.innerJoin(
							"_emdash_collections",
							"_emdash_collections.slug",
							"content_taxonomies.collection",
						)
						.select(["content_taxonomies.collection", "content_taxonomies.entry_id"])
						.where("content_taxonomies.taxonomy_id", "=", term.translationGroup)
						.execute();
				}
				await this.db
					.deleteFrom("content_taxonomies")
					.where("taxonomy_id", "=", term.translationGroup)
					.execute();
			}
		}

		const result = await this.db.deleteFrom("taxonomies").where("id", "=", id).executeTakeFirst();
		invalidateTaxonomyObjectCache();
		const groupsByCollection = new Map<string, string[]>();
		for (const { collection, entry_id } of unassigned) {
			const groups = groupsByCollection.get(collection);
			if (groups) groups.push(entry_id);
			else groupsByCollection.set(collection, [entry_id]);
		}
		for (const [collection, groups] of groupsByCollection) {
			// oxlint-disable-next-line no-await-in-loop -- one table per collection
			await this.notifyEntryGroups(collection, groups);
		}
		return (result.numDeletedRows ?? 0n) > 0n;
	}

	// --- Content-Taxonomy Junction (both ids store translation_groups) ---

	async attachToEntry(collection: string, entryId: string, taxonomyId: string): Promise<void> {
		const taxonomyGroup = await this.resolveTranslationGroup(taxonomyId);
		if (!taxonomyGroup) return;
		await this.attachGroupsToEntry(collection, entryId, [taxonomyGroup]);
	}

	/**
	 * Attach already-resolved term translation groups and return the number of
	 * assignments that did not already exist.
	 */
	async attachGroupsToEntry(
		collection: string,
		entryId: string,
		taxonomyGroups: string[],
	): Promise<number> {
		const uniqueGroups = [...new Set(taxonomyGroups)];
		if (uniqueGroups.length === 0) return 0;
		const entryGroup = await this.resolveEntryTranslationGroup(collection, entryId);
		if (!entryGroup) return 0;

		const inserted = await this.insertAssignments(collection, entryGroup, uniqueGroups);
		if (inserted > 0) {
			invalidateTaxonomyAssignmentsObjectCache();
			await this.notifyEntryGroups(collection, [entryGroup]);
		}
		return inserted;
	}

	private async insertAssignments(
		collection: string,
		entryGroup: string,
		taxonomyGroups: string[],
		onlyIf?: SqlCondition,
	): Promise<number> {
		let inserted = 0;
		try {
			for (const batch of chunks(taxonomyGroups, ASSIGNMENTS_PER_INSERT)) {
				const insert = this.db.insertInto("content_taxonomies");
				// oxlint-disable-next-line no-await-in-loop -- one statement per D1-safe batch
				const result = await (
					onlyIf
						? insert.columns(["collection", "entry_id", "taxonomy_id"]).expression(
								this.db
									.selectFrom("taxonomies")
									.select([
										sql<string>`CAST(${collection} AS TEXT)`.as("collection"),
										sql<string>`CAST(${entryGroup} AS TEXT)`.as("entry_id"),
										sql.ref<string>("translation_group").as("taxonomy_id"),
									])
									.distinct()
									.where("translation_group", "in", batch)
									.where(onlyIf),
							)
						: insert.values(
								batch.map((taxonomy_id) => ({ collection, entry_id: entryGroup, taxonomy_id })),
							)
				)
					.onConflict((oc) => oc.doNothing())
					.executeTakeFirst();
				inserted += Number(result.numInsertedOrUpdatedRows ?? 0n);
			}
		} catch (error) {
			// Earlier batches are already written.
			if (inserted > 0) invalidateTaxonomyAssignmentsObjectCache();
			throw error;
		}
		return inserted;
	}

	private async deleteAssignments(
		collection: string,
		entryGroup: string,
		taxonomyGroups: string[],
		onlyIf?: SqlCondition,
	): Promise<number> {
		let removed = 0;
		try {
			for (const batch of chunks(taxonomyGroups, SQL_BATCH_SIZE)) {
				let query = this.db
					.deleteFrom("content_taxonomies")
					.where("collection", "=", collection)
					.where("entry_id", "=", entryGroup)
					.where("taxonomy_id", "in", batch);
				if (onlyIf) query = query.where(onlyIf);
				// oxlint-disable-next-line no-await-in-loop -- one statement per D1-safe batch
				const result = await query.executeTakeFirst();
				removed += Number(result.numDeletedRows ?? 0n);
			}
		} catch (error) {
			// Earlier batches are already deleted.
			if (removed > 0) invalidateTaxonomyAssignmentsObjectCache();
			throw error;
		}
		return removed;
	}

	async detachFromEntry(collection: string, entryId: string, taxonomyId: string): Promise<void> {
		const [entryGroup, taxonomyGroup] = await Promise.all([
			this.resolveEntryTranslationGroup(collection, entryId),
			this.resolveTranslationGroup(taxonomyId),
		]);
		if (!entryGroup || !taxonomyGroup) return;

		const result = await this.db
			.deleteFrom("content_taxonomies")
			.where("collection", "=", collection)
			.where("entry_id", "=", entryGroup)
			.where("taxonomy_id", "=", taxonomyGroup)
			.executeTakeFirst();
		invalidateTaxonomyAssignmentsObjectCache();
		if ((result.numDeletedRows ?? 0n) > 0n) await this.notifyEntryGroups(collection, [entryGroup]);
	}

	/** Remove already-resolved term groups without replacing concurrent assignments. */
	async detachGroupsFromEntry(
		collection: string,
		entryId: string,
		taxonomyGroups: string[],
	): Promise<number> {
		const uniqueGroups = [...new Set(taxonomyGroups)];
		if (uniqueGroups.length === 0) return 0;
		const entryGroup = await this.resolveEntryTranslationGroup(collection, entryId);
		if (!entryGroup) return 0;

		const removed = await this.deleteAssignments(collection, entryGroup, uniqueGroups);
		if (removed > 0) {
			invalidateTaxonomyAssignmentsObjectCache();
			await this.notifyEntryGroups(collection, [entryGroup]);
		}
		return removed;
	}

	/**
	 * Taxonomy terms assigned to a content entry, resolved into a specific locale.
	 * Terms whose translation_group lacks a row in the requested locale are
	 * omitted — callers wanting fallback behaviour apply it themselves.
	 */
	async getTermsForEntry(
		collection: string,
		entryId: string,
		taxonomyName?: string,
		locale?: string,
	): Promise<Taxonomy[]> {
		const entryGroup = await this.resolveEntryTranslationGroup(collection, entryId);
		if (!entryGroup) return [];

		let query = this.db
			.selectFrom("content_taxonomies")
			.innerJoin("taxonomies", "taxonomies.translation_group", "content_taxonomies.taxonomy_id")
			.selectAll("taxonomies")
			.where("content_taxonomies.collection", "=", collection)
			.where("content_taxonomies.entry_id", "=", entryGroup);

		if (taxonomyName) query = query.where("taxonomies.name", "=", taxonomyName);
		if (locale !== undefined) query = query.where(localeMatches("taxonomies.locale", locale));

		const rows = await query.orderBy("taxonomies.locale", "asc").execute();
		const terms = rows.map((row) => this.rowToTaxonomy(row));
		if (locale === undefined) return terms;
		const selected = new Map<string, Taxonomy>();
		for (const term of terms) {
			const group = term.translationGroup ?? term.id;
			const current = selected.get(group);
			if (
				!current ||
				getLocaleRank(term.locale, locale) < getLocaleRank(current.locale, locale) ||
				(getLocaleRank(term.locale, locale) === getLocaleRank(current.locale, locale) &&
					term.id < current.id)
			) {
				selected.set(group, term);
			}
		}
		return [...selected.values()];
	}

	async getTermAssignmentsForEntry(
		collection: string,
		entryId: string,
		taxonomyName: string,
		locale: string,
		defaultLocale: string,
	): Promise<TaxonomyAssignmentResolution[]> {
		const entryGroup = await this.resolveEntryTranslationGroup(collection, entryId);
		if (!entryGroup) return [];

		const rows = await this.db
			.selectFrom("content_taxonomies")
			.innerJoin("taxonomies", "taxonomies.translation_group", "content_taxonomies.taxonomy_id")
			.selectAll("taxonomies")
			.select("content_taxonomies.taxonomy_id as assignment_group")
			.where("content_taxonomies.collection", "=", collection)
			.where("content_taxonomies.entry_id", "=", entryGroup)
			.where("taxonomies.name", "=", taxonomyName)
			.orderBy("content_taxonomies.taxonomy_id", "asc")
			.orderBy("taxonomies.locale", "asc")
			.execute();

		const byGroup = new Map<string, Taxonomy[]>();
		for (const row of rows) {
			const variants = byGroup.get(row.assignment_group) ?? [];
			variants.push(this.rowToTaxonomy(row));
			byGroup.set(row.assignment_group, variants);
		}

		const chain = [locale, ...(defaultLocale !== locale ? [defaultLocale] : [])];
		const chainLimit =
			getLocaleChainRank(defaultLocale, chain) + getLocaleCandidates(defaultLocale).length;
		return Array.from(byGroup, ([translationGroup, variants]) => {
			const candidates = variants
				.filter((variant) => getLocaleChainRank(variant.locale, chain) < chainLimit)
				.toSorted(
					(a, b) =>
						getLocaleChainRank(a.locale, chain) - getLocaleChainRank(b.locale, chain) ||
						a.id.localeCompare(b.id),
				);
			const term = candidates[0] ?? null;
			return {
				translationGroup,
				term,
				availableLocales: variants.map((variant) => variant.locale),
				translations: variants.map((variant) => ({
					id: variant.id,
					slug: variant.slug,
					locale: variant.locale,
				})),
			};
		});
	}

	/**
	 * Replace an entry's terms in one taxonomy. Term ids or translation groups are accepted and
	 * normalised to groups. With `basedOn`, the terms the change was made from, only the change is
	 * written, so a concurrent change to other terms stays. With `whileDraftBy`, each statement
	 * writes only while the entry is a draft by that author, so a publish between statements
	 * stops the rest of the change.
	 */
	async setTermsForEntry(
		collection: string,
		entryId: string,
		taxonomyName: string,
		termIds: string[],
		basedOn?: string[],
		options: { whileDraftBy?: string } = {},
	): Promise<void> {
		const entryGroup = await this.resolveEntryTranslationGroup(collection, entryId);
		if (!entryGroup) return;
		const onlyIf =
			options.whileDraftBy === undefined
				? undefined
				: draftByCondition(collection, entryId, options.whileDraftBy);

		const newGroups = await this.resolveTranslationGroups(termIds);
		const currentGroups = basedOn
			? await this.resolveTranslationGroups(basedOn)
			: new Set(
					(
						await this.db
							.selectFrom("content_taxonomies")
							.innerJoin(
								"taxonomies",
								"taxonomies.translation_group",
								"content_taxonomies.taxonomy_id",
							)
							.select(["content_taxonomies.taxonomy_id as group"])
							.distinct()
							.where("content_taxonomies.collection", "=", collection)
							.where("content_taxonomies.entry_id", "=", entryGroup)
							.where("taxonomies.name", "=", taxonomyName)
							.execute()
					).map((r) => r.group),
				);

		const toRemove = [...currentGroups].filter((g) => !newGroups.has(g));
		const toAdd = [...newGroups].filter((g) => !currentGroups.has(g));
		try {
			if (toRemove.length > 0)
				await this.deleteAssignments(collection, entryGroup, toRemove, onlyIf);
			if (toAdd.length > 0) await this.insertAssignments(collection, entryGroup, toAdd, onlyIf);
		} finally {
			if (toRemove.length > 0 || toAdd.length > 0) invalidateTaxonomyAssignmentsObjectCache();
		}
		if (toRemove.length > 0 || toAdd.length > 0) {
			await this.notifyEntryGroups(collection, [entryGroup]);
		}
	}

	private async resolveTranslationGroups(termIds: string[]): Promise<Set<string>> {
		const groups = new Set<string>();
		for (const id of termIds) {
			// oxlint-disable-next-line no-await-in-loop -- few terms, each its own lookup
			const group = await this.resolveTranslationGroup(id);
			if (group) groups.add(group);
		}
		return groups;
	}

	async clearEntryTerms(collection: string, entryId: string): Promise<number> {
		const entryGroup = await this.resolveEntryTranslationGroup(collection, entryId);
		if (!entryGroup) return 0;
		return this.clearEntryGroupTerms(collection, entryGroup);
	}

	/**
	 * Remove every term assignment held by an entry translation group. Takes the
	 * group rather than an entry id, so it still works after the group's last
	 * row has been deleted.
	 */
	async clearEntryGroupTerms(collection: string, entryGroup: string): Promise<number> {
		const result = await this.db
			.deleteFrom("content_taxonomies")
			.where("collection", "=", collection)
			.where("entry_id", "=", entryGroup)
			.executeTakeFirst();
		const removed = Number(result.numDeletedRows ?? 0);
		if (removed > 0) {
			invalidateTaxonomyAssignmentsObjectCache();
			await this.notifyEntryGroups(collection, [entryGroup]);
		}
		return removed;
	}

	/** Term assignments span a translation group, so every locale's room hears about them. */
	private notifyEntryGroups(collection: string, entryGroups: string[]): Promise<void> {
		return notifyEntryGroups(this.db, collection, entryGroups, ["terms"]);
	}

	private async resolveEntryTranslationGroup(
		collection: string,
		entryIdOrGroup: string,
	): Promise<string | null> {
		validateIdentifier(collection, "collection type");
		const tableName = `ec_${collection}`;
		const result = await sql<{ translation_group: string }>`
			SELECT translation_group
			FROM ${sql.ref(tableName)}
			WHERE id = ${entryIdOrGroup} OR translation_group = ${entryIdOrGroup}
			LIMIT 1
		`.execute(this.db);
		return result.rows[0]?.translation_group ?? null;
	}

	/**
	 * Count content entries that use any translation of this term. Accepts
	 * either a term id or a translation_group — we normalise to the group.
	 *
	 * Counts raw pivot rows regardless of the entry's status or deletion —
	 * drafts and trashed entries are included. User-facing counts (admin term
	 * list/get, public widget and term pages) use `fetchVisibleTermCounts`
	 * from `taxonomies/term-counts.ts` instead, which counts only publicly
	 * visible entries.
	 */
	async countEntriesWithTerm(termIdOrGroup: string): Promise<number> {
		const group = await this.resolveTranslationGroup(termIdOrGroup);
		if (!group) return 0;

		const result = await this.db
			.selectFrom("content_taxonomies")
			.select((eb) => eb.fn.count("entry_id").as("count"))
			.where("taxonomy_id", "=", group)
			.executeTakeFirst();
		return Number(result?.count ?? 0);
	}

	/**
	 * Resolve a parent reference (a row id or a translation_group) to the value
	 * persisted in `parent_id`: the parent's translation_group, which is
	 * locale-agnostic so the child stays nested in every locale. A
	 * translation_group normally equals its anchor row's id, which satisfies the
	 * self-FK on `parent_id`. If that anchor row is missing (a translation whose
	 * anchor was deleted), fall back to the id we were given so we never write a
	 * dangling FK value.
	 */
	private async resolveParentRef(idOrGroup: string): Promise<string> {
		const group = await this.resolveTranslationGroup(idOrGroup);
		if (!group) return idOrGroup;
		const anchor = await this.db
			.selectFrom("taxonomies")
			.select("id")
			.where("id", "=", group)
			.executeTakeFirst();
		return anchor ? group : idOrGroup;
	}

	private async resolveTranslationGroup(idOrGroup: string): Promise<string | null> {
		const row = await this.db
			.selectFrom("taxonomies")
			.select(["translation_group"])
			.where((eb) => eb.or([eb("id", "=", idOrGroup), eb("translation_group", "=", idOrGroup)]))
			.executeTakeFirst();
		return row?.translation_group ?? null;
	}

	/**
	 * Batch count entries for multiple taxonomy translation_groups.
	 * Chunks the query at SQL_BATCH_SIZE to stay below D1's bind-parameter limit.
	 * Returns a Map from translation_group to count.
	 *
	 * Pass translation_groups (not term ids) — `content_taxonomies.taxonomy_id`
	 * stores the translation_group so a single assignment spans every locale.
	 *
	 * Like `countEntriesWithTerm`, this counts raw pivot rows regardless of
	 * status/deletion; user-facing counts go through `fetchVisibleTermCounts`.
	 */
	async countEntriesForTerms(translationGroups: string[]): Promise<Map<string, number>> {
		if (translationGroups.length === 0) return new Map();

		const counts = new Map<string, number>();
		for (const chunk of chunks(translationGroups, SQL_BATCH_SIZE)) {
			const rows = await this.db
				.selectFrom("content_taxonomies")
				.select(["taxonomy_id", (eb) => eb.fn.count("entry_id").as("count")])
				.where("taxonomy_id", "in", chunk)
				.groupBy("taxonomy_id")
				.execute();

			for (const row of rows) {
				counts.set(row.taxonomy_id, Number(row.count || 0));
			}
		}
		return counts;
	}

	private rowToTaxonomy(row: Selectable<TaxonomyTable>): Taxonomy {
		return {
			id: row.id,
			name: row.name,
			slug: row.slug,
			label: row.label,
			parentId: row.parent_id,
			data: row.data ? JSON.parse(row.data) : null,
			locale: row.locale,
			translationGroup: row.translation_group,
			sortOrder: row.sort_order,
		};
	}
}
