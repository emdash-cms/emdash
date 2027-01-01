/**
 * MenuRepository — repository-level tests
 *
 * Mirrors the coverage style of the other repository test suites
 * (`redirect-handlers.test.ts`, `taxonomy.test.ts`, etc.). The repository is
 * the single layer responsible for snake_case ↔ camelCase mapping and for
 * cross-table operations (translation cloning, atomic set-items, delete with
 * explicit item cleanup for D1 safety).
 */

import { sql } from "kysely";
import type { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { handleMenuItemCreate } from "../../../src/api/handlers/menus.js";
import {
	MenuGoneError,
	MenuItemParentError,
	MenuRepository,
} from "../../../src/database/repositories/menu.js";
import type { Database } from "../../../src/database/types.js";
import {
	describeEachDialect,
	setupForDialect,
	setupTestDatabase,
	teardownForDialect,
	teardownTestDatabase,
	type DialectTestContext,
} from "../../utils/test-db.js";

describe("MenuRepository", () => {
	let db: Kysely<Database>;
	let repo: MenuRepository;

	beforeEach(async () => {
		db = await setupTestDatabase();
		repo = new MenuRepository(db);
	});

	afterEach(async () => {
		await teardownTestDatabase(db);
	});

	describe("row → entity mapping", () => {
		it("create() returns a camelCase Menu", async () => {
			const menu = await repo.create({ name: "primary", label: "Primary" });
			expect(menu).toMatchObject({ name: "primary", label: "Primary", locale: "en" });
			expect(typeof menu.createdAt).toBe("string");
			expect(typeof menu.updatedAt).toBe("string");
			expect(menu.translationGroup).toBe(menu.id);
			// no leakage of snake_case keys
			expect(menu).not.toHaveProperty("created_at");
			expect(menu).not.toHaveProperty("updated_at");
			expect(menu).not.toHaveProperty("translation_group");
		});

		it("createItem() returns a camelCase MenuItem", async () => {
			const menu = await repo.create({ name: "primary", label: "Primary" });
			const item = await repo.createItem(menu.id, menu.locale, {
				type: "custom",
				label: "Blog",
				customUrl: "/blog",
			});
			expect(item).toMatchObject({
				menuId: menu.id,
				type: "custom",
				label: "Blog",
				customUrl: "/blog",
				sortOrder: 0,
				parentId: null,
			});
			expect(item.translationGroup).toBe(item.id);
			expect(item).not.toHaveProperty("custom_url");
			expect(item).not.toHaveProperty("menu_id");
			expect(item).not.toHaveProperty("sort_order");
		});
	});

	describe("findMany() — list with item counts", () => {
		it("returns 0 when there are no items", async () => {
			await repo.create({ name: "primary", label: "Primary" });
			const rows = await repo.findMany();
			expect(rows).toHaveLength(1);
			expect(rows[0]!.itemCount).toBe(0);
		});

		it("counts items correctly", async () => {
			const menu = await repo.create({ name: "primary", label: "Primary" });
			await repo.createItem(menu.id, menu.locale, { type: "custom", label: "A", customUrl: "/a" });
			await repo.createItem(menu.id, menu.locale, { type: "custom", label: "B", customUrl: "/b" });
			const rows = await repo.findMany();
			expect(rows[0]!.itemCount).toBe(2);
		});

		it("filters by locale when supplied", async () => {
			await repo.create({ name: "primary", label: "Primary" });
			await repo.create({ name: "primary", label: "Principal", locale: "es" });
			const all = await repo.findMany();
			expect(all).toHaveLength(2);
			const en = await repo.findMany({ locale: "en" });
			expect(en).toHaveLength(1);
			expect(en[0]!.locale).toBe("en");
		});
	});

	describe("findByName()", () => {
		it("returns multiple rows when the same name has translations", async () => {
			const src = await repo.create({ name: "primary", label: "Primary" });
			await repo.create({
				name: "primary",
				label: "Principal",
				locale: "es",
				translationOf: src.id,
			});
			const both = await repo.findByName("primary");
			expect(both).toHaveLength(2);
			expect(both.map((m) => m.locale).toSorted()).toEqual(["en", "es"]);
		});

		it("scopes by locale when supplied", async () => {
			const src = await repo.create({ name: "primary", label: "Primary" });
			await repo.create({
				name: "primary",
				label: "Principal",
				locale: "es",
				translationOf: src.id,
			});
			const es = await repo.findByName("primary", { locale: "es" });
			expect(es).toHaveLength(1);
			expect(es[0]!.locale).toBe("es");
		});
	});

	describe("create() with translationOf", () => {
		it("clones items into the new locale and shares translation_group", async () => {
			const src = await repo.create({ name: "primary", label: "Primary" });
			await repo.createItem(src.id, src.locale, { type: "custom", label: "Home", customUrl: "/" });
			await repo.createItem(src.id, src.locale, {
				type: "custom",
				label: "About",
				customUrl: "/about",
			});

			const target = await repo.create({
				name: "primary",
				label: "Principal",
				locale: "es",
				translationOf: src.id,
			});

			expect(target.translationGroup).toBe(src.translationGroup);

			const items = await repo.findItems(target.id);
			expect(items).toHaveLength(2);
			expect(items.map((i) => i.label)).toEqual(["Home", "About"]);
			expect(items.every((i) => i.locale === "es")).toBe(true);
			// Each cloned item shares the source item's translation_group so the
			// nav entry is treated as "the same logical item" across translations.
			const srcItems = await repo.findItems(src.id);
			const srcGroupsByLabel = new Map(srcItems.map((i) => [i.label, i.translationGroup]));
			for (const cloned of items) {
				expect(cloned.translationGroup).toBe(srcGroupsByLabel.get(cloned.label));
			}
		});

		it("throws when the source menu doesn't exist", async () => {
			await expect(
				repo.create({
					name: "primary",
					label: "Principal",
					locale: "es",
					translationOf: "01XXNOTREALXXXXXXXXXXXXXXX",
				}),
			).rejects.toThrow(/source/i);
		});
	});

	describe("delete() removes items first (D1-safe)", () => {
		it("deletes a menu and all its items", async () => {
			const menu = await repo.create({ name: "primary", label: "Primary" });
			await repo.createItem(menu.id, menu.locale, {
				type: "custom",
				label: "Home",
				customUrl: "/",
			});
			expect(await repo.findItems(menu.id)).toHaveLength(1);

			const deleted = await repo.delete(menu.id);
			expect(deleted).toBe(true);

			// No menu left, no orphaned items in the table either.
			expect(await repo.findById(menu.id)).toBeNull();
			const orphans = await db
				.selectFrom("_emdash_menu_items")
				.selectAll()
				.where("menu_id", "=", menu.id)
				.execute();
			expect(orphans).toHaveLength(0);
		});

		it("returns false when the menu doesn't exist", async () => {
			const deleted = await repo.delete("01XXNOTREALXXXXXXXXXXXXXXX");
			expect(deleted).toBe(false);
		});
	});

	describe("updateItem()", () => {
		it("returns null when the item doesn't belong to the menu", async () => {
			const menu1 = await repo.create({ name: "primary", label: "Primary" });
			const menu2 = await repo.create({ name: "footer", label: "Footer" });
			const item = await repo.createItem(menu2.id, menu2.locale, {
				type: "custom",
				label: "A",
				customUrl: "/a",
			});
			// Try to update menu2's item via menu1.id — should fail.
			const result = await repo.updateItem(menu1.id, item.id, { customUrl: "/hijacked" });
			expect(result).toBeNull();
			// And the original value is untouched.
			const items = await repo.findItems(menu2.id);
			expect(items[0]!.customUrl).toBe("/a");
		});

		it("persists customUrl updates and keeps the camelCase shape", async () => {
			const menu = await repo.create({ name: "primary", label: "Primary" });
			const item = await repo.createItem(menu.id, menu.locale, {
				type: "custom",
				label: "Blog",
				customUrl: "/blog",
			});
			const updated = await repo.updateItem(menu.id, item.id, { customUrl: "/new-blog" });
			expect(updated?.customUrl).toBe("/new-blog");
			expect(updated).not.toHaveProperty("custom_url");
		});
	});

	describe("deleteItem()", () => {
		it("scopes the delete by menu_id", async () => {
			const a = await repo.create({ name: "primary", label: "Primary" });
			const b = await repo.create({ name: "footer", label: "Footer" });
			const item = await repo.createItem(b.id, b.locale, {
				type: "custom",
				label: "X",
				customUrl: "/x",
			});

			// Attempting to delete it through the wrong menu should be a no-op.
			expect(await repo.deleteItem(a.id, item.id)).toBe(false);
			expect((await repo.findItems(b.id)).length).toBe(1);

			// Through the correct menu it deletes.
			expect(await repo.deleteItem(b.id, item.id)).toBe(true);
			expect((await repo.findItems(b.id)).length).toBe(0);
		});
	});

	describe("setItems()", () => {
		it("assigns each replacement item its own translation group", async () => {
			const menu = await repo.create({ name: "primary", label: "Primary" });

			await repo.setItems(menu.id, menu.locale, [
				{ label: "Home", type: "custom", customUrl: "/" },
				{ label: "About", type: "custom", customUrl: "/about" },
			]);

			const items = await repo.findItems(menu.id);
			expect(items).toHaveLength(2);
			for (const item of items) {
				expect(item.translationGroup).toBe(item.id);
			}
		});

		it("replaces existing items atomically and resolves parentIndex", async () => {
			const menu = await repo.create({ name: "primary", label: "Primary" });
			await repo.createItem(menu.id, menu.locale, {
				type: "custom",
				label: "Old",
				customUrl: "/old",
			});

			const { itemCount } = await repo.setItems(menu.id, menu.locale, [
				{ label: "Root", type: "custom", customUrl: "/" },
				{ label: "Child", type: "custom", customUrl: "/child", parentIndex: 0 },
				{ label: "Grandchild", type: "custom", customUrl: "/gc", parentIndex: 1 },
			]);
			expect(itemCount).toBe(3);

			const items = await repo.findItems(menu.id);
			expect(items.map((i) => i.label)).toEqual(["Root", "Child", "Grandchild"]);
			const byLabel = new Map(items.map((i) => [i.label, i]));
			expect(byLabel.get("Root")!.parentId).toBeNull();
			expect(byLabel.get("Child")!.parentId).toBe(byLabel.get("Root")!.id);
			expect(byLabel.get("Grandchild")!.parentId).toBe(byLabel.get("Child")!.id);
		});

		it("throws MenuGoneError when the menu disappears mid-flight (concurrent delete)", async () => {
			// Simulates the race that the original handler's in-transaction
			// `notFoundSentinel` guarded against: another caller deletes the
			// menu between the handler's `resolveMenu` lookup and the
			// repository's destructive setItems write. Without the in-tx
			// existence check we'd happily insert orphan items on D1 (FKs off).
			const menu = await repo.create({ name: "primary", label: "Primary" });
			// Delete the menu's row (and any items) to mimic the racing call.
			await db.deleteFrom("_emdash_menu_items").where("menu_id", "=", menu.id).execute();
			await db.deleteFrom("_emdash_menus").where("id", "=", menu.id).execute();

			await expect(
				repo.setItems(menu.id, "en", [{ label: "Stray", type: "custom", customUrl: "/stray" }]),
			).rejects.toBeInstanceOf(MenuGoneError);

			// No orphan items left behind by the aborted transaction.
			const orphans = await db
				.selectFrom("_emdash_menu_items")
				.selectAll()
				.where("menu_id", "=", menu.id)
				.execute();
			expect(orphans).toHaveLength(0);
		});

		it("touches updated_at on the menu", async () => {
			const menu = await repo.create({ name: "primary", label: "Primary" });
			const before = (await repo.findById(menu.id))!.updatedAt;
			// Force a measurable gap so timestamp resolution doesn't flake.
			await new Promise((r) => setTimeout(r, 10));
			await repo.setItems(menu.id, menu.locale, [{ label: "X", type: "custom", customUrl: "/x" }]);
			const after = (await repo.findById(menu.id))!.updatedAt;
			expect(after >= before).toBe(true);
		});
	});

	describe("reorderItems()", () => {
		it("ignores updates that target items outside the menu", async () => {
			const a = await repo.create({ name: "primary", label: "Primary" });
			const b = await repo.create({ name: "footer", label: "Footer" });
			const aItem = await repo.createItem(a.id, a.locale, {
				type: "custom",
				label: "A",
				customUrl: "/a",
			});
			const bItem = await repo.createItem(b.id, b.locale, {
				type: "custom",
				label: "B",
				customUrl: "/b",
			});

			// Pass the foreign item id through menu A's reorder — it should be
			// silently ignored (the where("menu_id", "=", a.id) guard rejects it).
			await repo.reorderItems(a.id, [
				{ id: aItem.id, parentId: null, sortOrder: 5 },
				{ id: bItem.id, parentId: null, sortOrder: 99 },
			]);

			const aItems = await repo.findItems(a.id);
			const bItems = await repo.findItems(b.id);
			expect(aItems[0]!.sortOrder).toBe(5);
			expect(bItems[0]!.sortOrder).toBe(0); // unchanged
		});
	});

	describe("listTranslations()", () => {
		it("returns every translation in the group", async () => {
			const src = await repo.create({ name: "primary", label: "Primary" });
			await repo.create({
				name: "primary",
				label: "Principal",
				locale: "es",
				translationOf: src.id,
			});

			const byId = await repo.listTranslations(src.id);
			expect(byId).not.toBeNull();
			expect(byId!.translationGroup).toBe(src.translationGroup);
			expect(byId!.translations).toHaveLength(2);
			expect(byId!.translations.map((t) => t.locale).toSorted()).toEqual(["en", "es"]);

			const byGroup = await repo.listTranslations(src.translationGroup!);
			expect(byGroup!.translations).toHaveLength(2);
		});

		it("returns null when neither id nor group matches", async () => {
			const result = await repo.listTranslations("01XXNOTREALXXXXXXXXXXXXXXX");
			expect(result).toBeNull();
		});
	});
});

describeEachDialect("MenuRepository.create() with translationOf", (dialect) => {
	let ctx: DialectTestContext;
	let repo: MenuRepository;

	beforeEach(async () => {
		ctx = await setupForDialect(dialect);
		repo = new MenuRepository(ctx.db);
	});

	afterEach(async () => {
		await teardownForDialect(ctx);
	});

	it("copies a nested item that sorts before its parent", async () => {
		const src = await repo.create({ name: "primary", label: "Primary", locale: "en" });
		for (const label of ["A", "B", "C", "D"]) {
			await repo.createItem(src.id, "en", { type: "custom", label, customUrl: "/" });
		}
		const parent = await repo.createItem(src.id, "en", {
			type: "custom",
			label: "Parent",
			customUrl: "/parent",
		});
		await repo.createItem(src.id, "en", {
			type: "custom",
			label: "Child",
			customUrl: "/child",
			parentId: parent.id,
			sortOrder: 0,
		});

		const target = await repo.create({
			name: "primary",
			label: "Principal",
			locale: "fr",
			translationOf: src.id,
		});

		const items = await repo.findItems(target.id);
		expect(items).toHaveLength(6);
		const copiedParent = items.find((item) => item.label === "Parent");
		expect(items.find((item) => item.label === "Child")?.parentId).toBe(copiedParent?.id);
	});
});

async function waitForBlockedWriter(db: Kysely<Database>, pid: number) {
	await vi.waitFor(
		async () => {
			const waiting = await sql`
				SELECT pid FROM pg_stat_activity
				WHERE ${pid}::int = ANY(pg_blocking_pids(pid))
			`.execute(db);
			expect(waiting.rows.length).toBeGreaterThan(0);
		},
		{ timeout: 3000, interval: 10 },
	);
}

describeEachDialect("MenuRepository createItem() default sortOrder", (dialect) => {
	let ctx: DialectTestContext;
	let repo: MenuRepository;

	beforeEach(async () => {
		ctx = await setupForDialect(dialect);
		repo = new MenuRepository(ctx.db);
	});

	afterEach(async () => {
		await teardownForDialect(ctx);
	});

	it("appends with the next available sortOrder when omitted", async () => {
		const menu = await repo.create({ name: "primary", label: "Primary" });
		const a = await repo.createItem(menu.id, menu.locale, {
			type: "custom",
			label: "A",
			customUrl: "/a",
		});
		const b = await repo.createItem(menu.id, menu.locale, {
			type: "custom",
			label: "B",
			customUrl: "/b",
		});
		expect(a.sortOrder).toBe(0);
		expect(b.sortOrder).toBe(1);
	});

	it("assigns distinct positions within each parent when appends overlap", async () => {
		const menu = await repo.create({ name: "primary", label: "Primary" });
		const add = (label: string, parentId?: string, sortOrder?: number) =>
			repo.createItem(menu.id, menu.locale, {
				type: "custom",
				label,
				customUrl: "/",
				parentId,
				sortOrder,
			});
		const root = await add("Parent", undefined, 7);
		const children = await Promise.all(["A", "B", "C", "D"].map((label) => add(label, root.id)));
		expect(children.map((item) => item.sortOrder).toSorted((a, b) => a - b)).toEqual([0, 1, 2, 3]);
		const siblings = await Promise.all([add("Second"), add("Third")]);
		expect(siblings.map((item) => item.sortOrder).toSorted((a, b) => a - b)).toEqual([8, 9]);
	});

	it.skipIf(dialect !== "postgres")(
		"replaces a root item appended by an overlapping transaction",
		async () => {
			const menu = await repo.create({ name: "primary", label: "Primary" });
			const item = (label: string) => ({ type: "custom" as const, label, customUrl: "/" });
			await repo.createItem(menu.id, menu.locale, item("Original"));

			let replacement: Promise<{ itemCount: number }> | undefined;
			await ctx.db.transaction().execute(async (trx) => {
				const writer = await sql<{ pid: number }>`select pg_backend_pid() as pid`.execute(trx);
				await new MenuRepository(trx).createItem(menu.id, menu.locale, item("Appended"));
				replacement = repo.setItems(menu.id, menu.locale, [item("First"), item("Second")]);
				await waitForBlockedWriter(ctx.db, writer.rows[0]!.pid);
			});
			expect(await replacement).toEqual({ itemCount: 2 });
			const items = await repo.findItems(menu.id);
			expect(items.map(({ label, sortOrder }) => [label, sortOrder])).toEqual([
				["First", 0],
				["Second", 1],
			]);
		},
	);

	it.skipIf(dialect !== "postgres")(
		"lets a replacement finish before deleting the same menu",
		async () => {
			const menu = await repo.create({ name: "primary", label: "Primary" });
			const item = { type: "custom" as const, label: "Original", customUrl: "/" };
			await repo.createItem(menu.id, menu.locale, item);

			let deletion: Promise<unknown> | undefined;
			await ctx.db.transaction().execute(async (trx) => {
				const writer = await sql<{ pid: number }>`select pg_backend_pid() as pid`.execute(trx);
				const writerRepo = new MenuRepository(trx);
				await writerRepo.createItem(menu.id, menu.locale, { ...item, label: "Appended" });
				deletion = repo.delete(menu.id).catch((error: unknown) => error);
				await waitForBlockedWriter(ctx.db, writer.rows[0]!.pid);
				await writerRepo.setItems(menu.id, menu.locale, [{ ...item, label: "Replacement" }]);
			});
			expect(await deletion).toBe(true);
			expect(await repo.findById(menu.id)).toBeNull();
			expect(await repo.findItems(menu.id)).toEqual([]);
		},
	);

	it.skipIf(dialect !== "postgres")(
		"reports a missing menu when a root append waits for its deletion",
		async () => {
			const menu = await repo.create({ name: "primary", label: "Primary" });
			let append: ReturnType<typeof handleMenuItemCreate> | undefined;
			await ctx.db.transaction().execute(async (trx) => {
				const writer = await sql<{ pid: number }>`select pg_backend_pid() as pid`.execute(trx);
				await new MenuRepository(trx).delete(menu.id);
				append = handleMenuItemCreate(ctx.db, menu.name, {
					type: "custom",
					label: "New",
					customUrl: "/",
				});
				await waitForBlockedWriter(ctx.db, writer.rows[0]!.pid);
			});
			expect(await append).toMatchObject({ success: false, error: { code: "NOT_FOUND" } });
			expect(await repo.findItems(menu.id)).toEqual([]);
		},
	);

	it.skipIf(dialect !== "postgres")(
		"lets a menu replacement finish while a child append waits on its parent",
		async () => {
			const menu = await repo.create({ name: "primary", label: "Primary" });
			const parent = await repo.createItem(menu.id, menu.locale, {
				type: "custom",
				label: "Parent",
				customUrl: "/",
			});
			let append: Promise<unknown> | undefined;
			await ctx.db.transaction().execute(async (trx) => {
				// Pause a replacement between deleting the items and updating the menu.
				const {
					rows: [writer],
				} = await sql<{ pid: number }>`select pg_backend_pid() as pid`.execute(trx);
				await trx.deleteFrom("_emdash_menu_items").where("menu_id", "=", menu.id).execute();
				append = repo
					.createItem(menu.id, menu.locale, {
						type: "custom",
						label: "Child",
						customUrl: "/",
						parentId: parent.id,
					})
					.catch((error: unknown) => error);
				await waitForBlockedWriter(ctx.db, writer!.pid);
				await trx
					.updateTable("_emdash_menus")
					.set({ updated_at: new Date().toISOString() })
					.where("id", "=", menu.id)
					.execute();
			});
			expect(await append).toBeInstanceOf(MenuItemParentError);
		},
	);

	it("calculates sortOrder per parent scope", async () => {
		const menu = await repo.create({ name: "primary", label: "Primary" });
		const parent = await repo.createItem(menu.id, menu.locale, {
			type: "custom",
			label: "Parent",
			customUrl: "/p",
		});
		const child1 = await repo.createItem(menu.id, menu.locale, {
			type: "custom",
			label: "C1",
			customUrl: "/p/1",
			parentId: parent.id,
		});
		const child2 = await repo.createItem(menu.id, menu.locale, {
			type: "custom",
			label: "C2",
			customUrl: "/p/2",
			parentId: parent.id,
		});
		expect(child1.sortOrder).toBe(0);
		expect(child2.sortOrder).toBe(1);
	});
});

describeEachDialect("MenuRepository.deleteItem() with nested items", (dialect) => {
	let ctx: DialectTestContext;
	let repo: MenuRepository;

	beforeEach(async () => {
		ctx = await setupForDialect(dialect);
		repo = new MenuRepository(ctx.db);
	});

	afterEach(async () => {
		await teardownForDialect(ctx);
	});

	async function addItem(menuId: string, label: string, parentId?: string) {
		return repo.createItem(menuId, "en", { type: "custom", label, customUrl: "/", parentId });
	}

	it("deletes every nested item with the item", async () => {
		const menu = await repo.create({ name: "primary", label: "Primary" });
		const parent = await addItem(menu.id, "Parent");
		const child = await addItem(menu.id, "Child", parent.id);
		await addItem(menu.id, "Grandchild", child.id);
		await addItem(menu.id, "Sibling");

		expect(await repo.deleteItem(menu.id, parent.id)).toBe(true);

		expect((await repo.findItems(menu.id)).map((item) => item.label)).toEqual(["Sibling"]);
	});

	it("deletes items in a legacy parent cycle", async () => {
		const menu = await repo.create({ name: "primary", label: "Primary" });
		const a = await addItem(menu.id, "A");
		const b = await addItem(menu.id, "B", a.id);
		await ctx.db
			.updateTable("_emdash_menu_items")
			.set({ parent_id: b.id })
			.where("id", "=", a.id)
			.execute();

		expect(await repo.deleteItem(menu.id, a.id)).toBe(true);

		expect(await repo.findItems(menu.id)).toEqual([]);
	});

	// PostgreSQL's parent foreign key still cascades into other menus.
	it.skipIf(dialect === "postgres")(
		"keeps items in other menus that point at the deleted item",
		async () => {
			const primary = await repo.create({ name: "primary", label: "Primary" });
			const footer = await repo.create({ name: "footer", label: "Footer" });
			const parent = await addItem(primary.id, "Parent");
			const footerItem = await addItem(footer.id, "Footer item");
			await ctx.db
				.updateTable("_emdash_menu_items")
				.set({ parent_id: parent.id })
				.where("id", "=", footerItem.id)
				.execute();

			expect(await repo.deleteItem(primary.id, parent.id)).toBe(true);

			expect((await repo.findItems(footer.id)).map((item) => item.label)).toEqual(["Footer item"]);
		},
	);
});
