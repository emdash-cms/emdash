/**
 * Menu repository
 *
 * Owns every SQL touch for `_emdash_menus` and `_emdash_menu_items`, plus the
 * row→entity mapping. Matches the architecture used by every other resource
 * (content, taxonomies, redirects, comments, media): handlers stay thin and
 * orchestrate; the repository is the single place where snake_case DB columns
 * become camelCase entities (and vice versa).
 *
 * i18n: menus are per-locale. `(name, locale)` is unique. Translations of the
 * same menu share a `translation_group` ULID. Menu item `reference_id` stores
 * the referenced content's translation_group (not a specific row id) so a
 * single menu item survives content translations.
 */

import { sql } from "kysely";
import type { Compilable, Insertable, Kysely, Selectable } from "kysely";
import { ulid } from "ulidx";

import { localeMatches, localeOrder } from "../../i18n/query.js";
import { invalidateMenuObjectCache } from "../../object-cache/index.js";
import { SQL_BATCH_SIZE, chunks } from "../../utils/chunks.js";
import {
	executeAtomicBatchIfSupported,
	isPostgres,
	supportsAtomicBatch,
} from "../dialect-helpers.js";
import { withTransaction } from "../transaction.js";
import type { Database, MenuItemTable, MenuTable } from "../types.js";

/**
 * Thrown by a repository write when the menu the caller resolved earlier has
 * since been deleted. Handlers translate this to a
 * `NOT_FOUND` API response. Necessary because D1 disables FK enforcement
 * (so `ON DELETE CASCADE` won't fire), and an unchecked `setItems` would
 * happily insert items whose `menu_id` no longer exists, leaving orphans.
 */
export class MenuGoneError extends Error {
	constructor(public readonly menuId: string) {
		super(`Menu ${menuId} was deleted while being modified`);
		this.name = "MenuGoneError";
	}
}

export class MenuItemParentError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "MenuItemParentError";
	}
}

interface MenuWriteStatement extends Compilable {
	execute(): Promise<unknown>;
}

/**
 * Run the statements as one atomic batch where the adapter supports it (D1),
 * otherwise inside a transaction. D1 has no interactive transactions, so a
 * `withTransaction` there would commit each statement on its own. `check`
 * runs inside the transaction, or just before the batch on D1, where a read
 * can't be part of it.
 */
async function executeMenuWrite(
	db: Kysely<Database>,
	buildStatements: (target: Kysely<Database>) => readonly MenuWriteStatement[],
	check?: (target: Kysely<Database>) => Promise<void>,
): Promise<void> {
	if (supportsAtomicBatch(db)) {
		await check?.(db);
		const statements = buildStatements(db);
		if (statements.length > 0) await executeAtomicBatchIfSupported(db, statements);
		return;
	}
	await withTransaction(db, async (trx) => {
		await check?.(trx);
		for (const statement of buildStatements(trx)) {
			await statement.execute();
		}
	});
}

function insertItemRows(target: Kysely<Database>, rows: Insertable<MenuItemTable>[]) {
	const first = rows[0];
	if (!first) return [];
	// Postgres still has the `parent_id` foreign key and checks it after each
	// statement, and a copied child can come before its parent, so it gets a
	// single insert. SQLite has no such key, and the chunks keep each insert
	// within D1's bound-parameter limit.
	if (isPostgres(target)) return [target.insertInto("_emdash_menu_items").values(rows)];
	const rowsPerInsert = Math.max(1, Math.floor(SQL_BATCH_SIZE / Object.keys(first).length));
	return chunks(rows, rowsPerInsert).map((chunk) =>
		target.insertInto("_emdash_menu_items").values(chunk),
	);
}

async function validateItemParents(
	db: Kysely<Database>,
	menuId: string,
	changes: ReadonlyArray<{ id: string; parentId: string | null }>,
	newItemId?: string,
): Promise<void> {
	const rows = await db
		.selectFrom("_emdash_menu_items")
		.select(["id", "parent_id"])
		.where("menu_id", "=", menuId)
		.execute();
	const parents = new Map(rows.map((row) => [row.id, row.parent_id]));
	if (newItemId !== undefined) parents.set(newItemId, null);

	const originalParents = new Map(parents);
	const scopedChanges = changes.filter((change) => parents.has(change.id));
	// Overlay the whole batch before walking: a valid reorder may temporarily
	// form a cycle if its entries are considered one at a time.
	for (const change of scopedChanges) {
		parents.set(change.id, change.parentId);
	}

	const validated = new Set<string>();
	const changedIds = new Set(scopedChanges.map((change) => change.id));
	for (const id of changedIds) {
		const parentId = parents.get(id) ?? null;
		if (id !== newItemId && parentId === originalParents.get(id)) continue;
		if (parentId !== null && !parents.has(parentId)) {
			throw new MenuItemParentError("Parent item must exist in the same menu");
		}
		const path = new Set<string>();
		let cursor: string | null = id;
		while (cursor !== null && !validated.has(cursor)) {
			if (path.has(cursor)) {
				throw new MenuItemParentError("A menu item cannot be its own ancestor");
			}
			// Deleted ancestors render as roots; unchanged legacy links must not
			// prevent editing or reordering the remaining menu items.
			if (!parents.has(cursor)) break;
			path.add(cursor);
			cursor = parents.get(cursor) ?? null;
		}
		for (const ancestorId of path) validated.add(ancestorId);
	}
}

// ---------------------------------------------------------------------------
// Entity shapes (camelCase — what the API returns)
// ---------------------------------------------------------------------------

export interface Menu {
	id: string;
	name: string;
	label: string;
	createdAt: string;
	updatedAt: string;
	locale: string;
	translationGroup: string | null;
}

export interface MenuItem {
	id: string;
	menuId: string;
	parentId: string | null;
	sortOrder: number;
	type: string;
	referenceCollection: string | null;
	referenceId: string | null;
	customUrl: string | null;
	label: string;
	titleAttr: string | null;
	target: string | null;
	cssClasses: string | null;
	createdAt: string;
	locale: string;
	translationGroup: string | null;
}

export interface MenuListItem extends Menu {
	itemCount: number;
}

export interface MenuWithItems extends Menu {
	items: MenuItem[];
}

export interface MenuTranslation {
	id: string;
	name: string;
	label: string;
	locale: string;
	updatedAt: string;
}

// ---------------------------------------------------------------------------
// Input shapes
// ---------------------------------------------------------------------------

export interface CreateMenuInput {
	name: string;
	label: string;
	locale?: string;
	/**
	 * When set, the new menu joins the source menu's translation_group and
	 * inherits its items (cloned, with new ULIDs but the same translation_group
	 * per item so nav entries stay logically identified across translations).
	 */
	translationOf?: string;
}

export interface UpdateMenuInput {
	label?: string;
}

export interface CreateMenuItemInput {
	type: string;
	label: string;
	referenceCollection?: string;
	referenceId?: string;
	customUrl?: string;
	target?: string;
	titleAttr?: string;
	cssClasses?: string;
	parentId?: string;
	sortOrder?: number;
}

export interface UpdateMenuItemInput {
	label?: string;
	type?: string;
	referenceCollection?: string | null;
	referenceId?: string | null;
	customUrl?: string | null;
	target?: string;
	titleAttr?: string;
	cssClasses?: string;
	parentId?: string | null;
	sortOrder?: number;
}

/**
 * Item shape used by `setItems()`. Items are placed by array order. Children
 * point at parents via `parentIndex` (must reference an earlier index, so the
 * insert can resolve parents before children). The validation of that ordering
 * lives at the API boundary (`handleMenuSetItems`) so REST/MCP callers receive
 * the same error shape.
 */
export interface SetMenuItem {
	label: string;
	type: "custom" | "page" | "post" | "taxonomy" | "collection";
	customUrl?: string;
	referenceCollection?: string;
	referenceId?: string;
	titleAttr?: string;
	target?: string;
	cssClasses?: string;
	parentIndex?: number;
}

export interface ReorderItem {
	id: string;
	parentId: string | null;
	sortOrder: number;
}

// ---------------------------------------------------------------------------
// Row → entity mappers
// ---------------------------------------------------------------------------

function rowToMenu(row: Selectable<MenuTable>): Menu {
	return {
		id: row.id,
		name: row.name,
		label: row.label,
		createdAt: row.created_at,
		updatedAt: row.updated_at,
		locale: row.locale,
		translationGroup: row.translation_group,
	};
}

function nextItemOrder(db: Kysely<Database>, menuId: string, parentId?: string) {
	const items = db
		.selectFrom("_emdash_menu_items")
		.select(({ fn }) => fn.max("sort_order").as("max"))
		.where("menu_id", "=", menuId);
	const siblings =
		parentId == null
			? items.where("parent_id", "is", null)
			: items.where("parent_id", "=", parentId);
	return sql<number>`coalesce((${siblings}), -1) + 1`;
}

function rowToMenuItem(row: Selectable<MenuItemTable>): MenuItem {
	return {
		id: row.id,
		menuId: row.menu_id,
		parentId: row.parent_id,
		sortOrder: row.sort_order,
		type: row.type,
		referenceCollection: row.reference_collection,
		referenceId: row.reference_id,
		customUrl: row.custom_url,
		label: row.label,
		titleAttr: row.title_attr,
		target: row.target,
		cssClasses: row.css_classes,
		createdAt: row.created_at,
		locale: row.locale,
		translationGroup: row.translation_group,
	};
}

// ---------------------------------------------------------------------------
// Repository
// ---------------------------------------------------------------------------

export class MenuRepository {
	constructor(private db: Kysely<Database>) {}

	// --- Menus -------------------------------------------------------------

	/**
	 * List menus with their item counts. When `locale` is omitted, returns
	 * every locale variant as its own row (consistent with the admin listing
	 * model: each translation is its own menu for editing purposes).
	 */
	async findMany(options: { locale?: string } = {}): Promise<MenuListItem[]> {
		// Single LEFT JOIN + GROUP BY for the per-menu count. Avoids N+1.
		let query = this.db
			.selectFrom("_emdash_menus as m")
			.leftJoin("_emdash_menu_items as i", "i.menu_id", "m.id")
			.select(({ fn }) => [
				"m.id",
				"m.name",
				"m.label",
				"m.created_at",
				"m.updated_at",
				"m.locale",
				"m.translation_group",
				fn.count<number>("i.id").as("itemCount"),
			])
			.groupBy([
				"m.id",
				"m.name",
				"m.label",
				"m.created_at",
				"m.updated_at",
				"m.locale",
				"m.translation_group",
			])
			.orderBy("m.name", "asc");
		if (options.locale !== undefined)
			query = query.where(localeMatches("m.locale", options.locale));
		const rows = await query.execute();

		return rows.map((row) => ({
			// Postgres returns count() as `string`; SQLite as `number`. Normalize.
			itemCount: typeof row.itemCount === "string" ? Number(row.itemCount) : row.itemCount,
			...rowToMenu({
				id: row.id,
				name: row.name,
				label: row.label,
				created_at: row.created_at,
				updated_at: row.updated_at,
				locale: row.locale,
				translation_group: row.translation_group,
			}),
		}));
	}

	/**
	 * Find every menu row matching `name` (one per locale on multi-locale
	 * installs). Callers use this both to look up a single menu (when locale
	 * is supplied) and to detect AMBIGUOUS_LOCALE situations (`length > 1`).
	 */
	async findByName(name: string, options: { locale?: string } = {}): Promise<Menu[]> {
		let query = this.db.selectFrom("_emdash_menus").selectAll().where("name", "=", name);
		if (options.locale !== undefined) {
			query = query
				.where(localeMatches("locale", options.locale))
				.orderBy(localeOrder("locale", options.locale), "asc")
				.orderBy("id", "asc");
		} else {
			query = query.orderBy("locale", "asc");
		}
		const rows = await query.execute();
		return rows.map(rowToMenu);
	}

	async findById(id: string): Promise<Menu | null> {
		const row = await this.db
			.selectFrom("_emdash_menus")
			.selectAll()
			.where("id", "=", id)
			.executeTakeFirst();
		return row ? rowToMenu(row) : null;
	}

	/** Fetch a menu plus its items, ordered by `sort_order`. */
	async findWithItems(menuId: string): Promise<MenuWithItems | null> {
		const menu = await this.findById(menuId);
		if (!menu) return null;
		const items = await this.findItems(menuId);
		return { ...menu, items };
	}

	async findItems(menuId: string): Promise<MenuItem[]> {
		const rows = await this.db
			.selectFrom("_emdash_menu_items")
			.selectAll()
			.where("menu_id", "=", menuId)
			.orderBy("sort_order", "asc")
			.execute();
		return rows.map(rowToMenuItem);
	}

	/** Batch variant of {@link findItems}: the items of several menus, unordered. */
	async findItemsForMenus(menuIds: string[]): Promise<MenuItem[]> {
		const items: MenuItem[] = [];
		for (const batch of chunks(menuIds, SQL_BATCH_SIZE)) {
			const rows = await this.db
				.selectFrom("_emdash_menu_items")
				.selectAll()
				.where("menu_id", "in", batch)
				.execute();
			for (const row of rows) items.push(rowToMenuItem(row));
		}
		return items;
	}

	/**
	 * Returns true when a menu already exists for the given `(name, locale)`.
	 * Used by the handler to surface a CONFLICT before attempting the insert.
	 */
	async existsByNameAndLocale(name: string, locale: string): Promise<boolean> {
		const row = await this.db
			.selectFrom("_emdash_menus")
			.select("id")
			.where("name", "=", name)
			.where(localeMatches("locale", locale))
			.executeTakeFirst();
		return row !== undefined;
	}

	/**
	 * Create a menu. When `translationOf` is supplied the new menu joins the
	 * source menu's translation_group and clones its items (each clone gets a
	 * fresh ULID, but inherits the source item's `translation_group` so a
	 * given nav entry resolves to "the same item" across menu translations).
	 *
	 * If the source menu is missing this throws — callers should validate
	 * existence via `findById` first to return a clean NOT_FOUND.
	 */
	async create(input: CreateMenuInput): Promise<Menu> {
		const id = ulid();

		let translationGroup: string = id;
		let sourceItems: Selectable<MenuItemTable>[] = [];
		if (input.translationOf) {
			const source = await this.findById(input.translationOf);
			if (!source) throw new Error("Source menu for translation not found");
			translationGroup = source.translationGroup ?? source.id;
			sourceItems = await this.db
				.selectFrom("_emdash_menu_items")
				.selectAll()
				.where("menu_id", "=", source.id)
				.orderBy("sort_order", "asc")
				.execute();
		}

		// old-id → new-id map so parent pointers land on the clones.
		const idMap = new Map<string, string>();
		for (const item of sourceItems) idMap.set(item.id, ulid());
		const itemRows: Insertable<MenuItemTable>[] = sourceItems.map((item) => ({
			id: idMap.get(item.id)!,
			menu_id: id,
			parent_id: item.parent_id ? (idMap.get(item.parent_id) ?? null) : null,
			sort_order: item.sort_order,
			type: item.type,
			reference_collection: item.reference_collection,
			reference_id: item.reference_id,
			custom_url: item.custom_url,
			label: item.label,
			title_attr: item.title_attr,
			target: item.target,
			css_classes: item.css_classes,
			...(input.locale !== undefined ? { locale: input.locale } : {}),
			translation_group: item.translation_group ?? item.id,
		}));

		await executeMenuWrite(this.db, (target) => [
			target.insertInto("_emdash_menus").values({
				id,
				name: input.name,
				label: input.label,
				...(input.locale !== undefined ? { locale: input.locale } : {}),
				translation_group: translationGroup,
			}),
			...insertItemRows(target, itemRows),
		]);

		invalidateMenuObjectCache();

		const created = await this.findById(id);
		if (!created) throw new Error("Failed to create menu");
		return created;
	}

	async update(id: string, input: UpdateMenuInput): Promise<Menu | null> {
		const existing = await this.findById(id);
		if (!existing) return null;

		const values: Record<string, unknown> = {};
		if (input.label !== undefined) values.label = input.label;

		if (Object.keys(values).length > 0) {
			await this.db.updateTable("_emdash_menus").set(values).where("id", "=", id).execute();
			invalidateMenuObjectCache();
		}

		return (await this.findById(id))!;
	}

	/**
	 * Delete a menu. Items are deleted explicitly to avoid relying on the
	 * `ON DELETE CASCADE` FK declared in migration 005, which migration 036
	 * removed: that FK is what made #1021 destructive on D1 (the cascade
	 * fired when the i18n migration dropped `_emdash_menus`), so dropping
	 * the FK was the fix. The explicit delete keeps the runtime working
	 * the same way before and after the migration.
	 */
	async delete(id: string): Promise<boolean> {
		const existing = await this.findById(id);
		if (!existing) return false;

		await executeMenuWrite(this.db, (target) => [
			target.deleteFrom("_emdash_menu_items").where("menu_id", "=", id),
			target.deleteFrom("_emdash_menus").where("id", "=", id),
		]);
		invalidateMenuObjectCache();
		return true;
	}

	/**
	 * List every translation of a menu (by id or translation_group).
	 *
	 * Returns `null` when neither the id nor the group resolves to a menu,
	 * mapped to NOT_FOUND by the handler.
	 */
	async listTranslations(
		idOrGroup: string,
	): Promise<{ translationGroup: string | null; translations: MenuTranslation[] } | null> {
		const anchor = await this.db
			.selectFrom("_emdash_menus")
			.selectAll()
			.where((eb) => eb.or([eb("id", "=", idOrGroup), eb("translation_group", "=", idOrGroup)]))
			.executeTakeFirst();
		if (!anchor) return null;

		const group = anchor.translation_group ?? anchor.id;
		const rows = await this.db
			.selectFrom("_emdash_menus")
			.selectAll()
			.where("translation_group", "=", group)
			.orderBy("locale", "asc")
			.execute();

		return {
			translationGroup: group,
			translations: rows.map((row) => ({
				id: row.id,
				name: row.name,
				locale: row.locale,
				label: row.label,
				updatedAt: row.updated_at,
			})),
		};
	}

	// --- Items -------------------------------------------------------------

	/**
	 * Insert a menu item. `locale` is propagated from the parent menu so
	 * `_emdash_menu_items.locale` mirrors the menu's locale (queries can scope
	 * by locale without a join).
	 *
	 * When `sortOrder` is omitted, the next position within the same parent
	 * scope is used (max + 1). The fresh `translation_group` defaults to the
	 * item's own id, matching the migration 036 backfill.
	 */
	async createItem(menuId: string, locale: string, input: CreateMenuItemInput): Promise<MenuItem> {
		const id = ulid();
		if (input.parentId !== undefined) {
			await validateItemParents(this.db, menuId, [{ id, parentId: input.parentId }], id);
		}
		const insert = (db: Kysely<Database>) =>
			db
				.insertInto("_emdash_menu_items")
				.values({
					id,
					menu_id: menuId,
					parent_id: input.parentId ?? null,
					sort_order: input.sortOrder ?? nextItemOrder(db, menuId, input.parentId),
					type: input.type,
					reference_collection: input.referenceCollection ?? null,
					reference_id: input.referenceId ?? null,
					custom_url: input.customUrl ?? null,
					label: input.label,
					title_attr: input.titleAttr ?? null,
					target: input.target ?? null,
					css_classes: input.cssClasses ?? null,
					locale,
					translation_group: id,
				})
				.execute();

		if (input.sortOrder === undefined && isPostgres(this.db)) {
			// Lock the row shared by siblings before reading their maximum position.
			// Locking the menu for a submenu would invert the item-first order of setItems.
			await withTransaction(this.db, async (trx) => {
				if (input.parentId == null) {
					await trx
						.selectFrom("_emdash_menus")
						.select("id")
						.where("id", "=", menuId)
						.forNoKeyUpdate()
						.executeTakeFirstOrThrow();
				} else {
					const parent = await trx
						.selectFrom("_emdash_menu_items")
						.select("id")
						.where("menu_id", "=", menuId)
						.where("id", "=", input.parentId)
						.forNoKeyUpdate()
						.executeTakeFirst();
					if (!parent) throw new MenuItemParentError("Parent item must exist in the same menu");
				}
				await insert(trx);
			});
		} else {
			await insert(this.db);
		}

		invalidateMenuObjectCache();

		const row = await this.db
			.selectFrom("_emdash_menu_items")
			.selectAll()
			.where("id", "=", id)
			.executeTakeFirstOrThrow();
		return rowToMenuItem(row);
	}

	/**
	 * Update a menu item. Caller must ensure the item belongs to the menu —
	 * the `where("menu_id", "=", menuId)` guard prevents cross-menu writes.
	 * Returns `null` if the item is not found within the menu.
	 */
	async updateItem(
		menuId: string,
		itemId: string,
		input: UpdateMenuItemInput,
	): Promise<MenuItem | null> {
		const existing = await this.db
			.selectFrom("_emdash_menu_items")
			.select("id")
			.where("id", "=", itemId)
			.where("menu_id", "=", menuId)
			.executeTakeFirst();
		if (!existing) return null;
		if (input.parentId !== undefined) {
			await validateItemParents(this.db, menuId, [{ id: itemId, parentId: input.parentId }]);
		}

		const values: Record<string, unknown> = {};
		if (input.label !== undefined) values.label = input.label;
		if (input.type !== undefined) {
			// A new type replaces the whole link, so the old link's fields don't linger.
			values.type = input.type;
			values.reference_collection = input.referenceCollection ?? null;
			values.reference_id = input.referenceId ?? null;
			values.custom_url = input.customUrl ?? null;
		} else if (input.customUrl !== undefined) {
			values.custom_url = input.customUrl;
		}
		if (input.target !== undefined) values.target = input.target;
		if (input.titleAttr !== undefined) values.title_attr = input.titleAttr;
		if (input.cssClasses !== undefined) values.css_classes = input.cssClasses;
		if (input.parentId !== undefined) values.parent_id = input.parentId;
		if (input.sortOrder !== undefined) values.sort_order = input.sortOrder;

		if (Object.keys(values).length > 0) {
			await this.db
				.updateTable("_emdash_menu_items")
				.set(values)
				.where("id", "=", itemId)
				.execute();
			invalidateMenuObjectCache();
		}

		const row = await this.db
			.selectFrom("_emdash_menu_items")
			.selectAll()
			.where("id", "=", itemId)
			.executeTakeFirstOrThrow();
		return rowToMenuItem(row);
	}

	/**
	 * Delete an item scoped to its menu, together with every item nested under
	 * it. Returns false if nothing was deleted.
	 *
	 * SQLite and D1 have no `parent_id` cascade since migration 036, so the
	 * nested items are deleted explicitly. The recursion stays inside the menu:
	 * an item whose parent is in another menu is top level in its own menu.
	 * `union` (not `unionAll`) keeps the recursion finite when legacy data has
	 * a parent cycle. The CTE stays inside the subquery so the statement starts
	 * with DELETE: the playground database (`EmDashPreviewDB`) counts statements
	 * that start with WITH as reads and reports no deleted rows for them.
	 */
	async deleteItem(menuId: string, itemId: string): Promise<boolean> {
		const subtree = this.db
			.withRecursive("subtree(id)", (db) =>
				db
					.selectFrom("_emdash_menu_items")
					.select("id")
					.where("id", "=", itemId)
					.where("menu_id", "=", menuId)
					.union(
						db
							.selectFrom("_emdash_menu_items as child")
							.innerJoin("subtree", "subtree.id", "child.parent_id")
							.select("child.id")
							.where("child.menu_id", "=", menuId),
					),
			)
			.selectFrom("subtree")
			.select("subtree.id");
		const result = await this.db
			.deleteFrom("_emdash_menu_items")
			.where("id", "in", subtree)
			.execute();
		const deleted = result[0]?.numDeletedRows !== 0n;
		if (deleted) invalidateMenuObjectCache();
		return deleted;
	}

	/**
	 * Atomic replace: delete every existing item and re-insert in order.
	 * `parentIndex` (validated by the caller) is resolved against the live
	 * insert order so children always reference real parent ids.
	 *
	 * Returns the count of inserted items (matches the existing handler API).
	 */
	async setItems(
		menuId: string,
		locale: string,
		items: SetMenuItem[],
	): Promise<{ itemCount: number }> {
		const insertedIds: string[] = [];
		const itemRows: Insertable<MenuItemTable>[] = [];
		for (let i = 0; i < items.length; i++) {
			const item = items[i];
			if (!item) continue;
			const id = ulid();
			const parentId =
				item.parentIndex !== undefined ? (insertedIds[item.parentIndex] ?? null) : null;
			itemRows.push({
				id,
				translation_group: id,
				menu_id: menuId,
				parent_id: parentId,
				sort_order: i,
				type: item.type,
				reference_collection: item.referenceCollection ?? null,
				reference_id: item.referenceId ?? null,
				custom_url: item.customUrl ?? null,
				label: item.label,
				title_attr: item.titleAttr ?? null,
				target: item.target ?? null,
				css_classes: item.cssClasses ?? null,
				locale,
			});
			insertedIds.push(id);
		}

		await executeMenuWrite(
			this.db,
			(target) => [
				target.deleteFrom("_emdash_menu_items").where("menu_id", "=", menuId),
				...insertItemRows(target, itemRows),
				target
					.updateTable("_emdash_menus")
					.set({ updated_at: new Date().toISOString() })
					.where("id", "=", menuId),
			],
			// The handler resolved the menu before this call; if a concurrent
			// menu_delete landed in between, inserting new items would
			// silently orphan them. On SQLite the FK from migration 005 was
			// removed by migration 036 and not restored, so nothing at the
			// schema level stops the orphans.
			async (target) => {
				const stillThere = await target
					.selectFrom("_emdash_menus")
					.select("id")
					.where("id", "=", menuId)
					.executeTakeFirst();
				if (!stillThere) throw new MenuGoneError(menuId);
			},
		);

		invalidateMenuObjectCache();
		return { itemCount: items.length };
	}

	/**
	 * Batch reorder items. Each entry is applied scoped to the menu so a
	 * malicious payload cannot move foreign items into this menu's siblings.
	 */
	async reorderItems(menuId: string, items: ReorderItem[]): Promise<MenuItem[]> {
		await executeMenuWrite(
			this.db,
			(target) =>
				items.map((item) =>
					target
						.updateTable("_emdash_menu_items")
						.set({ parent_id: item.parentId, sort_order: item.sortOrder })
						.where("id", "=", item.id)
						.where("menu_id", "=", menuId),
				),
			(target) => validateItemParents(target, menuId, items),
		);
		invalidateMenuObjectCache();
		return this.findItems(menuId);
	}
}
