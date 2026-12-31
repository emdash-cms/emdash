import { sql, type Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { CORE_UPDATE_OPTION } from "../../../src/api/handlers/update-check.js";
import { IP_SALT_OPTION_KEY, PREVIEW_SECRET_OPTION_KEY } from "../../../src/config/secrets.js";
import { isReadOnlyGuardError } from "../../../src/database/read-only-guard.js";
import { OptionsRepository } from "../../../src/database/repositories/options.js";
import type { Database } from "../../../src/database/types.js";
import { EXCLUSIVE_HOOK_KEY_PREFIX } from "../../../src/plugins/hooks.js";
import { READ_ONLY_BYPASS_OPTION, READ_ONLY_OPTION } from "../../../src/read-only.js";
import { SCHEDULER_HEARTBEAT_OPTION } from "../../../src/scheduler-health.js";
import { SITE_ID_OPTION } from "../../../src/transfer/site-id.js";
import {
	describeEachDialect,
	setupForDialectWithCollections,
	teardownForDialect,
	type DialectTestContext,
} from "../../utils/test-db.js";

const BOOKKEEPING_OPTIONS = [
	READ_ONLY_BYPASS_OPTION,
	"emdash:backups_last_run",
	SITE_ID_OPTION,
	SCHEDULER_HEARTBEAT_OPTION,
	PREVIEW_SECRET_OPTION_KEY,
	IP_SALT_OPTION_KEY,
	CORE_UPDATE_OPTION,
	"_redirect_loop_ids",
	`${EXCLUSIVE_HOOK_KEY_PREFIX}email:deliver`,
];

async function freeze(db: Kysely<Database>, value = JSON.stringify({ message: null })) {
	await sql`INSERT INTO options (name, value) VALUES (${READ_ONLY_OPTION}, ${value})`.execute(db);
}

async function unfreeze(db: Kysely<Database>) {
	await sql`DELETE FROM options WHERE name = ${READ_ONLY_OPTION}`.execute(db);
}

async function expectRefused(write: Promise<unknown>): Promise<void> {
	const error = await write.then(
		() => null,
		(caught: unknown) => caught,
	);
	expect(error, "write should be refused").not.toBeNull();
	expect(isReadOnlyGuardError(error)).toBe(true);
}

/** One write of each kind to a content table, a portable table, `options` and `_plugin_storage`. */
function guardedWrites(db: Kysely<Database>, suffix: string): Array<() => Promise<unknown>> {
	return [
		() =>
			sql`INSERT INTO ec_post (id, slug, title) VALUES (${`p-${suffix}`}, ${suffix}, 'New')`.execute(
				db,
			),
		() => sql`UPDATE ec_post SET title = 'Changed' WHERE id = 'post-1'`.execute(db),
		() => sql`DELETE FROM ec_post WHERE id = 'post-1'`.execute(db),
		() =>
			sql`INSERT INTO _emdash_menus (id, name, label) VALUES (${`m-${suffix}`}, ${`menu-${suffix}`}, 'Menu')`.execute(
				db,
			),
		() => sql`UPDATE _emdash_menus SET label = 'Changed' WHERE id = 'menu-1'`.execute(db),
		() => sql`DELETE FROM _emdash_menus WHERE id = 'menu-1'`.execute(db),
		() => new OptionsRepository(db).set(`site:title:${suffix}`, "New"),
		() => sql`UPDATE options SET value = '"Changed"' WHERE name = 'site:title'`.execute(db),
		() => new OptionsRepository(db).delete("site:title"),
		() =>
			sql`
				INSERT INTO _plugin_storage (plugin_id, collection, id, data)
				VALUES ('forms', 'submissions', ${`s-${suffix}`}, '{}')
			`.execute(db),
		() => sql`UPDATE _plugin_storage SET data = '{"a":1}' WHERE id = 'submission-1'`.execute(db),
		() => sql`DELETE FROM _plugin_storage WHERE id = 'submission-1'`.execute(db),
	];
}

describeEachDialect("read-only guard triggers", (dialect) => {
	let ctx: DialectTestContext;

	beforeEach(async () => {
		ctx = await setupForDialectWithCollections(dialect);
		const db = ctx.db;
		await sql`INSERT INTO ec_post (id, slug, title) VALUES ('post-1', 'one', 'One')`.execute(db);
		await sql`INSERT INTO _emdash_menus (id, name, label) VALUES ('menu-1', 'main', 'Main')`.execute(
			db,
		);
		await new OptionsRepository(db).set("site:title", "Site");
		await sql`
			INSERT INTO _plugin_storage (plugin_id, collection, id, data)
			VALUES ('forms', 'submissions', 'submission-1', '{}')
		`.execute(db);
		await sql`
			INSERT INTO _emdash_redirects (id, source, destination) VALUES ('redirect-1', '/old', '/new')
		`.execute(db);
	});

	afterEach(async () => {
		await teardownForDialect(ctx);
	});

	it("refuses every write to guarded tables while the mode is on", async () => {
		await freeze(ctx.db);
		for (const write of guardedWrites(ctx.db, "frozen")) await expectRefused(write());

		const posts = await sql<{ title: string }>`SELECT title FROM ec_post`.execute(ctx.db);
		expect(posts.rows).toEqual([{ title: "One" }]);
	});

	it("allows every write while the row is absent", async () => {
		for (const write of guardedWrites(ctx.db, "open")) await write();

		await freeze(ctx.db);
		await unfreeze(ctx.db);
		await sql`INSERT INTO ec_post (id, slug, title) VALUES ('post-2', 'two', 'Two')`.execute(
			ctx.db,
		);
	});

	it("still refuses when the row's value is malformed", async () => {
		await freeze(ctx.db, "not json");
		await expectRefused(
			sql`UPDATE ec_post SET title = 'Changed' WHERE id = 'post-1'`.execute(ctx.db),
		);
		await expectRefused(new OptionsRepository(ctx.db).set("site:title", "Changed"));
	});

	it("lets bookkeeping options, auth provider storage and redirect hits through", async () => {
		await freeze(ctx.db);
		const options = new OptionsRepository(ctx.db);
		for (const name of BOOKKEEPING_OPTIONS) {
			await options.set(name, "first");
			await options.set(name, "second");
			expect(await options.get(name)).toBe("second");
			expect(await options.delete(name)).toBe(true);
		}

		await sql`
			INSERT INTO _plugin_storage (plugin_id, collection, id, data)
			VALUES ('auth:atproto', 'sessions', 'session-1', '{}')
		`.execute(ctx.db);
		await sql`UPDATE _plugin_storage SET data = '{"a":1}' WHERE id = 'session-1'`.execute(ctx.db);
		await sql`DELETE FROM _plugin_storage WHERE id = 'session-1'`.execute(ctx.db);

		await sql`
			UPDATE _emdash_redirects SET hits = hits + 1, last_hit_at = '2026-12-17T00:00:00.000Z'
			WHERE id = 'redirect-1'
		`.execute(ctx.db);
		await expectRefused(
			sql`UPDATE _emdash_redirects SET updated_at = '2026-12-17' WHERE id = 'redirect-1'`.execute(
				ctx.db,
			),
		);
		await expectRefused(
			sql`UPDATE _emdash_redirects SET destination = '/elsewhere' WHERE id = 'redirect-1'`.execute(
				ctx.db,
			),
		);
	});

	it("refuses an update that moves a row into or out of the exemption", async () => {
		await new OptionsRepository(ctx.db).set(SITE_ID_OPTION, "site");
		await freeze(ctx.db);

		await expectRefused(
			sql`UPDATE options SET name = 'site:tagline' WHERE name = ${SITE_ID_OPTION}`.execute(ctx.db),
		);
		await expectRefused(
			sql`UPDATE options SET name = ${SCHEDULER_HEARTBEAT_OPTION} WHERE name = 'site:title'`.execute(
				ctx.db,
			),
		);
		await expectRefused(
			sql`UPDATE _plugin_storage SET plugin_id = 'auth:forms' WHERE id = 'submission-1'`.execute(
				ctx.db,
			),
		);
	});

	it("compares exempt names exactly, not as LIKE patterns", async () => {
		await freeze(ctx.db);
		await expectRefused(new OptionsRepository(ctx.db).set("emdashXsite_id", "x"));
		await expectRefused(new OptionsRepository(ctx.db).set("emdash:exclusive_hook", "x"));
		await expectRefused(
			sql`
				INSERT INTO _plugin_storage (plugin_id, collection, id, data)
				VALUES ('authXatproto', 'sessions', 'session-2', '{}')
			`.execute(ctx.db),
		);
	});

	if (dialect === "postgres") {
		describe("PostgreSQL", () => {
			it("refuses TRUNCATE on guarded tables", async () => {
				await freeze(ctx.db);
				for (const table of ["ec_post", "_emdash_menus", "options", "_plugin_storage"]) {
					await expectRefused(sql`TRUNCATE ${sql.ref(table)} CASCADE`.execute(ctx.db));
				}
				expect(await new OptionsRepository(ctx.db).get("site:title")).toBe("Site");
			});

			it("raises a dedicated SQLSTATE", async () => {
				await freeze(ctx.db);
				const error = await sql`DELETE FROM ec_post`.execute(ctx.db).catch((caught) => caught);
				expect(error).toMatchObject({ code: "RO001", message: "EMDASH_SITE_READ_ONLY" });
			});
		});
	}
});
