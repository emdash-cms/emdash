import type { DialectAdapter } from "kysely";
import { Kysely, SqliteDialect, sql } from "kysely";
import { afterEach, describe, expect, it, vi } from "vitest";

import { NodeSqliteCompatDatabase as Database } from "#node-sqlite";

import { LockingSqliteAdapter, readMigrationLock } from "../../../src/database/migration-lock.js";
import { MIGRATION_NAMES, runMigrations } from "../../../src/database/migrations/runner.js";
import type { Database as EmDashDatabase } from "../../../src/database/types.js";

class LockingSqliteDialect extends SqliteDialect {
	override createAdapter(): DialectAdapter {
		return new LockingSqliteAdapter();
	}
}

const LOCK_WRITE = /^update "_emdash_migrations_lock" set "is_locked" = \?/i;
const LOCK_OPTIONS = { lockTable: "_emdash_migrations_lock", lockRowId: "migration_lock" };

afterEach(() => {
	vi.useRealTimers();
});

describe("LockingSqliteAdapter", () => {
	it("releases the lock after a successful run when the first release write fails", async () => {
		const sqlite = new Database(":memory:");
		const prepare = sqlite.prepare.bind(sqlite);
		let lockWrites = 0;
		sqlite.prepare = ((source: string) => {
			if (LOCK_WRITE.test(source) && ++lockWrites === 2) {
				throw new Error("D1_ERROR: Network connection lost.");
			}
			return prepare(source);
		}) as typeof sqlite.prepare;
		const db = new Kysely<EmDashDatabase>({
			dialect: new LockingSqliteDialect({ database: sqlite }),
		});
		try {
			await expect(runMigrations(db)).resolves.toEqual({ applied: [...MIGRATION_NAMES] });
			expect(await readMigrationLock(db)).toBeNull();
		} finally {
			await db.destroy();
		}
	});

	it("renews its lease while it holds the lock and removes it on release", async () => {
		vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
		const sqlite = new Database(":memory:");
		sqlite.exec(`
			CREATE TABLE _emdash_migrations_lock (id TEXT PRIMARY KEY, is_locked INTEGER NOT NULL DEFAULT 0);
			INSERT INTO _emdash_migrations_lock (id, is_locked) VALUES ('migration_lock', 0);
		`);
		const db = new Kysely<EmDashDatabase>({
			dialect: new LockingSqliteDialect({ database: sqlite }),
		});
		const adapter = db.getExecutor().adapter as LockingSqliteAdapter;
		const leases = async () =>
			(
				await sql<{ id: string; is_locked: number }>`
					SELECT id, is_locked FROM _emdash_migrations_lock WHERE id != 'migration_lock'
				`.execute(db)
			).rows;
		try {
			await adapter.acquireMigrationLock(db, LOCK_OPTIONS);
			const heldSince = await readMigrationLock(db);
			expect(await leases()).toEqual([
				{ id: `migration_lock_lease:${heldSince}`, is_locked: expect.any(Number) },
			]);

			await sql`UPDATE _emdash_migrations_lock SET is_locked = 0 WHERE id != 'migration_lock'`.execute(
				db,
			);
			await vi.advanceTimersByTimeAsync(10_000);
			const [renewed] = await leases();
			expect(renewed?.is_locked).toBeGreaterThan(Date.now() - 5_000);

			await adapter.releaseMigrationLock(db, LOCK_OPTIONS);
			await vi.advanceTimersByTimeAsync(30_000);
			expect(await readMigrationLock(db)).toBeNull();
			expect(await leases()).toEqual([]);
		} finally {
			await db.destroy();
		}
	});
});
