import { sql, type Kysely } from "kysely";
import { afterEach, beforeEach, expect, it } from "vitest";

import {
	disableReadOnly,
	enableReadOnly,
	getReadOnlyStatus,
	type ReadOnlyStatus,
} from "../../../src/api/handlers/read-only.js";
import type { ApiResult } from "../../../src/api/types.js";
import { isReadOnlyGuardError } from "../../../src/database/read-only-guard.js";
import { EntryLockRepository } from "../../../src/database/repositories/entry-locks.js";
import type { Database } from "../../../src/database/types.js";
import { parseReadOnlyState, READ_ONLY_OPTION } from "../../../src/read-only.js";
import { SchemaRegistry } from "../../../src/schema/registry.js";
import {
	describeEachDialect,
	setupForDialectWithCollections,
	teardownForDialect,
	type DialectTestContext,
} from "../../utils/test-db.js";

const ADMIN = { id: "admin-1", ip: "203.0.113.7" };

function expectData(result: ApiResult<ReadOnlyStatus>): ReadOnlyStatus {
	if (!result.success) throw new Error(`${result.error.code}: ${result.error.message}`);
	return result.data;
}

async function storedState(db: Kysely<Database>) {
	const row = await db
		.selectFrom("options")
		.select("value")
		.where("name", "=", READ_ONLY_OPTION)
		.executeTakeFirst();
	return parseReadOnlyState(row?.value);
}

async function auditEntries(db: Kysely<Database>) {
	return db
		.selectFrom("audit_logs")
		.select(["action", "actor_id", "actor_ip", "resource_type", "resource_id", "details", "status"])
		.where("action", "like", "site_read_only_%")
		.orderBy("timestamp")
		.orderBy("id")
		.execute();
}

async function addUser(db: Kysely<Database>, id: string, name: string | null) {
	await db
		.insertInto("users")
		.values({
			id,
			email: `${id}@example.com`,
			name,
			role: 50,
			email_verified: 1,
			avatar_url: null,
			data: null,
		})
		.execute();
}

describeEachDialect("read-only controls", (dialect) => {
	let ctx: DialectTestContext;

	beforeEach(async () => {
		ctx = await setupForDialectWithCollections(dialect);
		await addUser(ctx.db, ADMIN.id, "Ada Admin");
		await sql`INSERT INTO ec_post (id, slug, title) VALUES ('post-1', 'first', 'First')`.execute(
			ctx.db,
		);
	});

	afterEach(async () => {
		await teardownForDialect(ctx);
	});

	it("reports the mode as off with nothing open", async () => {
		expect(expectData(await getReadOnlyStatus(ctx.db))).toEqual({
			enabled: false,
			message: null,
			enabledAt: null,
			enabledBy: null,
			settled: true,
			activeEditors: [],
		});
	});

	it("turns the mode on, keeps who and when on a message change, and turns it off", async () => {
		const on = expectData(
			await enableReadOnly(ctx.db, ADMIN, "  Moving to a new account.\r\nBack soon.  "),
		);
		expect(on).toMatchObject({
			enabled: true,
			message: "Moving to a new account.\nBack soon.",
			enabledBy: { id: ADMIN.id, name: "Ada Admin" },
			settled: true,
		});
		expect(on.enabledAt).toEqual(expect.any(String));
		const first = await storedState(ctx.db);
		if (dialect === "postgres") expect(first?.settleXid).toMatch(/^\d+$/);
		else expect(first?.settleXid).toBeNull();

		await expect(
			sql`UPDATE ec_post SET title = 'x' WHERE id = 'post-1'`.execute(ctx.db),
		).rejects.toSatisfy(isReadOnlyGuardError);

		const again = expectData(
			await enableReadOnly(ctx.db, ADMIN, "Moving to a new account.\nBack soon."),
		);
		expect(again.enabledAt).toBe(on.enabledAt);

		await addUser(ctx.db, "admin-2", null);
		const changed = expectData(await enableReadOnly(ctx.db, { id: "admin-2" }, null));
		expect(changed).toMatchObject({
			enabled: true,
			message: null,
			enabledAt: on.enabledAt,
			enabledBy: { id: ADMIN.id, name: "Ada Admin" },
		});
		expect((await storedState(ctx.db))?.settleXid).toBe(first?.settleXid);

		const off = expectData(await disableReadOnly(ctx.db, ADMIN));
		expect(off).toMatchObject({ enabled: false, message: null, enabledBy: null, settled: true });
		expect(await storedState(ctx.db)).toBeNull();
		expect(expectData(await disableReadOnly(ctx.db, ADMIN)).enabled).toBe(false);
		await sql`UPDATE ec_post SET title = 'x' WHERE id = 'post-1'`.execute(ctx.db);

		const entries = await auditEntries(ctx.db);
		expect(entries).toHaveLength(3);
		expect(
			entries.map((entry) => [entry.action, entry.actor_id, JSON.parse(entry.details ?? "null")]),
		).toEqual(
			expect.arrayContaining([
				["site_read_only_enable", ADMIN.id, { message: "Moving to a new account.\nBack soon." }],
				["site_read_only_enable", "admin-2", { message: null }],
				["site_read_only_disable", ADMIN.id, { message: null }],
			]),
		);
		for (const entry of entries) {
			expect(entry).toMatchObject({
				resource_type: "site_setting",
				resource_id: READ_ONLY_OPTION,
				status: "success",
			});
		}
		expect(entries.find((entry) => entry.actor_id === ADMIN.id)?.actor_ip).toBe(ADMIN.ip);
	});

	it("falls back to the email, then the id, for who turned the mode on", async () => {
		await addUser(ctx.db, "nameless", null);
		expect(expectData(await enableReadOnly(ctx.db, { id: "nameless" }, null)).enabledBy).toEqual({
			id: "nameless",
			name: "nameless@example.com",
		});
		await disableReadOnly(ctx.db, ADMIN);
		expect(expectData(await enableReadOnly(ctx.db, { id: "gone" }, null)).enabledBy).toEqual({
			id: "gone",
			name: "gone",
		});
	});

	it("reports a malformed row as on", async () => {
		await sql`INSERT INTO options (name, value) VALUES (${READ_ONLY_OPTION}, 'not json')`.execute(
			ctx.db,
		);
		expect(expectData(await getReadOnlyStatus(ctx.db))).toMatchObject({
			enabled: true,
			message: null,
			enabledAt: null,
			enabledBy: null,
			settled: dialect !== "postgres",
		});
		expect(expectData(await disableReadOnly(ctx.db, ADMIN)).enabled).toBe(false);
	});

	it.each([
		["a tab", "Closed\tfor now"],
		["a lone carriage return", "Closed\rfor now"],
		["a NUL", "Closed\u0000"],
		["a C1 control", "Closed\u0085"],
		["DEL", "Closed\u007f"],
		["a right-to-left override", "Closed \u202Efor now"],
		["a directional isolate", "Closed \u2067for now"],
		["a left-to-right mark", "Closed\u200E"],
		["an Arabic letter mark", "Closed\u061C"],
		["501 characters", "a".repeat(501)],
	])("rejects a message with %s", async (_label, message) => {
		const result = await enableReadOnly(ctx.db, ADMIN, message);
		expect(result).toMatchObject({ success: false, error: { code: "VALIDATION_ERROR" } });
		expect(await storedState(ctx.db)).toBeNull();
	});

	it("accepts 500 characters, line breaks and non-Latin text", async () => {
		const long = "é".repeat(500);
		expect(expectData(await enableReadOnly(ctx.db, ADMIN, long)).message).toBe(long);
		const multiline = "الموقع للقراءة فقط\nSee you soon 👋";
		expect(expectData(await enableReadOnly(ctx.db, ADMIN, multiline)).message).toBe(multiline);
		expect(expectData(await enableReadOnly(ctx.db, ADMIN, "   ")).message).toBeNull();
	});

	it("lists live leases on existing entries with their locale and title", async () => {
		const registry = new SchemaRegistry(ctx.db);
		await registry.createCollection({
			slug: "product",
			label: "Products",
			labelSingular: "Product",
		});
		await registry.createField("product", { slug: "name", label: "Name", type: "string" });
		await registry.updateCollection("product", { titleField: "name" });
		await registry.createCollection({ slug: "note", label: "Notes", labelSingular: "Note" });
		await registry.createField("note", { slug: "body", label: "Body", type: "text" });

		await sql`INSERT INTO ec_post (id, slug, title, locale) VALUES ('post-en', 'hello', 'Hello', 'en')`.execute(
			ctx.db,
		);
		await sql`INSERT INTO ec_post (id, slug, title, locale) VALUES ('post-fr', 'bonjour', 'Bonjour', 'fr')`.execute(
			ctx.db,
		);
		await sql`INSERT INTO ec_post (id, slug, title, locale, deleted_at) VALUES ('post-trashed', 'old', 'Old', 'en', '2026-01-01T00:00:00.000Z')`.execute(
			ctx.db,
		);
		await sql`INSERT INTO ec_post (id, slug, title) VALUES ('post-expired', 'stale', 'Stale')`.execute(
			ctx.db,
		);
		await sql`INSERT INTO ec_product (id, slug, name) VALUES ('product-1', 'widget', 'Widget')`.execute(
			ctx.db,
		);
		await sql`INSERT INTO ec_note (id, slug, body) VALUES ('note-1', 'n', 'Body text')`.execute(
			ctx.db,
		);
		await addUser(ctx.db, "ana", "Ana Silva");
		await addUser(ctx.db, "bo", null);

		const locks = new EntryLockRepository(ctx.db);
		const lease = { leaseSeconds: 420, token: "tab" };
		await locks.acquire({ ...lease, collection: "post", entryId: "post-en", userId: "ana" });
		await locks.acquire({ ...lease, collection: "post", entryId: "post-fr", userId: "bo" });
		await locks.acquire({ ...lease, collection: "post", entryId: "post-trashed", userId: "ana" });
		await locks.acquire({ ...lease, collection: "post", entryId: "post-deleted", userId: "ana" });
		await locks.acquire({ ...lease, collection: "product", entryId: "product-1", userId: "ana" });
		await locks.acquire({ ...lease, collection: "note", entryId: "note-1", userId: "bo" });
		await locks.acquire({ ...lease, collection: "gone", entryId: "x", userId: "ana" });
		await ctx.db
			.insertInto("_emdash_entry_locks")
			.values({
				collection: "post",
				entry_id: "post-expired",
				user_id: "ana",
				token: "old",
				acquired_at: "2026-01-01T00:00:00.000Z",
				expires_at: "2026-01-01T00:07:00.000Z",
			})
			.execute();

		await enableReadOnly(ctx.db, ADMIN, null);
		const status = expectData(await getReadOnlyStatus(ctx.db));
		const editors = [...status.activeEditors].toSorted((a, b) =>
			a.entryId.localeCompare(b.entryId),
		);
		expect(editors).toEqual([
			{
				collection: "note",
				entryId: "note-1",
				locale: "en",
				title: null,
				userId: "bo",
				userName: "bo@example.com",
				acquiredAt: expect.any(String),
			},
			expect.objectContaining({
				collection: "post",
				entryId: "post-en",
				locale: "en",
				title: "Hello",
				userName: "Ana Silva",
			}),
			expect.objectContaining({
				collection: "post",
				entryId: "post-fr",
				locale: "fr",
				title: "Bonjour",
				userId: "bo",
			}),
			expect.objectContaining({ collection: "product", entryId: "product-1", title: "Widget" }),
		]);
	});
});
