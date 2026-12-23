import type { Kysely, MigrationLockOptions } from "kysely";
import { SqliteAdapter, sql } from "kysely";
import { MIGRATION_LOCK_ID } from "kysely/migration";

import { isMissingTableError } from "../utils/db-errors.js";
import { MIGRATION_LOCK_BUSY_MESSAGE } from "./pg-migration-lock.js";

export const MIGRATION_LOCK_TABLE = "_emdash_migrations_lock";

const RELEASE_ATTEMPTS = 3;

/**
 * A run that holds the lock keeps a lease row next to the lock row, with the id
 * `migration_lock_lease:<lock id>`, and renews it every LEASE_RENEW_MS while it
 * runs. A run cancelled partway (a Worker request whose time ran out, a killed
 * CLI) stops renewing. Once its lease is older than MIGRATION_LOCK_LEASE_MS,
 * the next run takes the lock over in one conditional write and applies the
 * pending migrations, re-running the one that was cut off. It does so only when
 * the caller's replay check (see `allowExpiredLeaseTakeOver`) says that
 * migration can run again. A lock without a lease row, taken by a build before
 * leases, is still left for a person.
 */
const LEASE_ROW_PREFIX = "migration_lock_lease:";
const MIGRATION_LOCK_LEASE_MS = 60_000;
const LEASE_RENEW_MS = 10_000;

/** The database's clock, so lease ages do not depend on the clocks of the runs. */
const DATABASE_NOW_MS = sql<number>`(CAST(strftime('%s', 'now') AS INTEGER) * 1000)`;

function leaseRowId(heldSince: number): string {
	return `${LEASE_ROW_PREFIX}${heldSince}`;
}

interface HeldLock {
	heldSince: number;
	options: MigrationLockOptions;
	renewal: ReturnType<typeof setInterval>;
	lost: boolean;
}

// eslint-disable-next-line typescript/no-explicit-any -- matches the DialectAdapter signature
type ReplayCheck = (db: Kysely<any>) => Promise<boolean>;

export const MIGRATION_LOCK_LOST_MESSAGE =
	"This migration run lost the migration lock: its lease expired and another run took it over";

const RELEASE_LOCK_DOCS_URL =
	"https://docs.emdashcms.com/deployment/core-migrations/#release-a-stuck-migration-lock";

export function migrationLockHeldMessage(heldSince: number): string {
	return (
		`The migration lock has been held since ${new Date(heldSince).toISOString()} (lock ${heldSince}). ` +
		"A migration may still be running; if none is, check the database and release the lock: " +
		RELEASE_LOCK_DOCS_URL
	);
}

/** When the lock was taken, as carried by the busy error of `LockingSqliteAdapter`. */
export function busyLockHeldSince(error: unknown): number | undefined {
	if (typeof error !== "object" || error === null) return undefined;
	const heldSince: unknown = Reflect.get(error, "heldSince");
	return typeof heldSince === "number" && heldSince > 0 ? heldSince : undefined;
}

/**
 * SQLite adapter that takes the migration lock in a database row, for a
 * database whose clients have no connection-level lock to share (D1).
 *
 * Kysely creates the lock table with a single row, but none of its adapters
 * writes to it. The holder stores the time it took the lock in `is_locked`
 * (0 means free) and clears the row only while it still holds that time. A
 * lock whose holder never released it stays until its lease expires (see
 * LEASE_ROW_PREFIX), `clearMigrationLock` runs, or a person takes it over.
 */
export class LockingSqliteAdapter extends SqliteAdapter {
	// eslint-disable-next-line typescript/no-explicit-any -- matches the DialectAdapter signature
	readonly #held = new WeakMap<Kysely<any>, HeldLock>();
	#takeOverFrom: number | undefined;
	#mayReplay: ReplayCheck | undefined;

	/**
	 * Take over a lock whose lease expired only while `mayReplay` resolves true.
	 * It runs before the takeover and answers whether the migration the
	 * takeover would run again can restart without losing data. Without a
	 * check, an expired lock is left for a person.
	 */
	allowExpiredLeaseTakeOver(mayReplay: ReplayCheck): void {
		this.#mayReplay = mayReplay;
	}

	/**
	 * Make the next acquire take the lock from the holder that took it at
	 * `heldSince` instead of waiting for a free lock. One conditional write
	 * replaces the old holder's time with this run's, so the lock is never free
	 * for another run to take. A lock freed in the meantime is taken as usual.
	 */
	takeOverMigrationLock(heldSince: number): void {
		this.#takeOverFrom = heldSince;
	}

	override async acquireMigrationLock(
		// eslint-disable-next-line typescript/no-explicit-any -- matches the DialectAdapter signature
		db: Kysely<any>,
		options: MigrationLockOptions,
	): Promise<void> {
		const takeOverFrom = this.#takeOverFrom;
		this.#takeOverFrom = undefined;
		const heldSince = Date.now();
		// The lease is written before the lock, so no lock of this build is ever
		// held without one.
		await db
			.insertInto(options.lockTable)
			.values({ id: leaseRowId(heldSince), is_locked: DATABASE_NOW_MS })
			.onConflict((conflict) => conflict.column("id").doUpdateSet({ is_locked: DATABASE_NOW_MS }))
			.execute();
		const claim = db
			.updateTable(options.lockTable)
			.set({ is_locked: heldSince })
			.where("id", "=", options.lockRowId);
		const result = await (
			takeOverFrom === undefined
				? claim.where("is_locked", "=", 0)
				: claim.where("is_locked", "in", [0, takeOverFrom])
		).executeTakeFirst();
		if (result.numUpdatedRows === 1n) {
			if (takeOverFrom !== undefined) await deleteLease(db, options, takeOverFrom);
		} else {
			let holder = await readHolder(db, options);
			const tookOver =
				takeOverFrom === undefined &&
				holder > 0 &&
				(await this.#mayReplayFirstPending(db)) &&
				(await takeOverExpiredLease(db, options, holder, heldSince));
			if (!tookOver) {
				// Another run may have taken the expired lock first; report that run's lock.
				if (takeOverFrom === undefined && holder > 0) holder = await readHolder(db, options);
				await deleteLease(db, options, heldSince);
				throw Object.assign(new Error(MIGRATION_LOCK_BUSY_MESSAGE), { heldSince: holder });
			}
		}
		const renewal = setInterval(() => {
			void this.#renewLease(db, options, heldSince);
		}, LEASE_RENEW_MS);
		// Node: a pending renewal must not keep the CLI process alive.
		if (typeof renewal === "object" && "unref" in renewal) renewal.unref();
		this.#held.set(db, { heldSince, options, renewal, lost: false });
	}

	async #mayReplayFirstPending(
		// eslint-disable-next-line typescript/no-explicit-any -- matches the DialectAdapter signature
		db: Kysely<any>,
	): Promise<boolean> {
		if (this.#mayReplay === undefined) return false;
		return this.#mayReplay(db).catch(() => false);
	}

	/**
	 * Throw unless this run still holds the lock it took on `db`. The migration
	 * runner calls it before and after each migration. A run whose lock was
	 * taken over can still overlap the new holder for the one migration it was
	 * running, but it does not record that migration or start another.
	 */
	async assertMigrationLockHeld(
		// eslint-disable-next-line typescript/no-explicit-any -- matches the DialectAdapter signature
		db: Kysely<any>,
	): Promise<void> {
		const held = this.#held.get(db);
		// A migration called outside a migrator run took no lock to check.
		if (held === undefined) return;
		if (!held.lost) {
			const row = await db
				.selectFrom(held.options.lockTable)
				.select("is_locked")
				.where("id", "=", held.options.lockRowId)
				.executeTakeFirst();
			if (Number(row?.is_locked ?? 0) === held.heldSince) return;
			held.lost = true;
		}
		throw new Error(MIGRATION_LOCK_LOST_MESSAGE);
	}

	async #renewLease(
		// eslint-disable-next-line typescript/no-explicit-any -- matches the DialectAdapter signature
		db: Kysely<any>,
		options: MigrationLockOptions,
		heldSince: number,
	): Promise<void> {
		try {
			const result = await db
				.updateTable(options.lockTable)
				.set({ is_locked: DATABASE_NOW_MS })
				.where("id", "=", leaseRowId(heldSince))
				.where(
					sql<boolean>`exists (select 1 from ${sql.table(options.lockTable)} as held where held.id = ${options.lockRowId} and held.is_locked = ${heldSince})`,
				)
				.executeTakeFirst();
			if (result.numUpdatedRows === 0n) {
				// Another run took the lock over after this run's lease expired. The
				// next assertMigrationLockHeld stops this run.
				const held = this.#held.get(db);
				if (held !== undefined) {
					held.lost = true;
					clearInterval(held.renewal);
				}
				console.error(
					`[emdash] migration run ${heldSince} lost the migration lock: its lease expired and another run took it over`,
				);
			}
		} catch (error) {
			// The next renewal retries; the lease expires only after several misses.
			console.error("[emdash] failed to renew the migration lock lease:", error);
		}
	}

	override async releaseMigrationLock(
		// eslint-disable-next-line typescript/no-explicit-any -- matches the DialectAdapter signature
		db: Kysely<any>,
		options: MigrationLockOptions,
	): Promise<void> {
		// Kysely also calls this after acquireMigrationLock threw.
		const held = this.#held.get(db);
		if (held === undefined) return;
		this.#held.delete(db);
		clearInterval(held.renewal);
		const { heldSince } = held;
		// A lock left behind by a successful run goes unnoticed until the next
		// pending migration, so a failed write is retried. The write is
		// conditional on this run's acquire time, so a retry after a write that
		// landed can still clear a lock another run took in the same millisecond.
		for (let attempt = 1; ; attempt++) {
			try {
				// oxlint-disable-next-line no-await-in-loop -- retries are sequential
				await db
					.updateTable(options.lockTable)
					.set({ is_locked: 0 })
					.where("id", "=", options.lockRowId)
					.where("is_locked", "=", heldSince)
					.execute();
				break;
			} catch (error) {
				// The lease stays and stops being renewed, so the lock left behind
				// can be taken over once the lease expires.
				if (attempt === RELEASE_ATTEMPTS) throw error;
			}
		}
		await deleteLease(db, options, heldSince);
	}
}

/**
 * Take the lock from `holder` when its lease has not been renewed for
 * MIGRATION_LOCK_LEASE_MS. One conditional write swaps the holder's id for
 * this run's, so of several runs that find the same expired lease, one wins.
 */
async function takeOverExpiredLease(
	// eslint-disable-next-line typescript/no-explicit-any -- matches the DialectAdapter signature
	db: Kysely<any>,
	options: MigrationLockOptions,
	holder: number,
	heldSince: number,
): Promise<boolean> {
	const result = await db
		.updateTable(options.lockTable)
		.set({ is_locked: heldSince })
		.where("id", "=", options.lockRowId)
		.where("is_locked", "=", holder)
		.where(
			sql<boolean>`exists (select 1 from ${sql.table(options.lockTable)} as lease where lease.id = ${leaseRowId(holder)} and lease.is_locked < ${DATABASE_NOW_MS} - ${MIGRATION_LOCK_LEASE_MS})`,
		)
		.executeTakeFirst();
	if (result.numUpdatedRows !== 1n) return false;
	console.warn(
		`[emdash] took over the migration lock held since ${new Date(holder).toISOString()} (lock ${holder}): ` +
			`its holder stopped renewing its lease, so it no longer runs. The migration it was applying, if any, runs again.`,
	);
	await deleteLease(db, options, holder);
	return true;
}

async function readHolder(
	// eslint-disable-next-line typescript/no-explicit-any -- matches the DialectAdapter signature
	db: Kysely<any>,
	options: MigrationLockOptions,
): Promise<number> {
	const row = await db
		.selectFrom(options.lockTable)
		.select("is_locked")
		.where("id", "=", options.lockRowId)
		.executeTakeFirst()
		.catch(() => undefined);
	return Number(row?.is_locked ?? 0);
}

async function deleteLease(
	// eslint-disable-next-line typescript/no-explicit-any -- matches the DialectAdapter signature
	db: Kysely<any>,
	options: MigrationLockOptions,
	heldSince: number,
): Promise<void> {
	// Two runs can take the same millisecond as their id and share a lease row,
	// so the row stays while the lock has that id. A lease row left behind names
	// a lock that is no longer held, so it is harmless; failing here must not
	// fail the run.
	await db
		.deleteFrom(options.lockTable)
		.where("id", "=", leaseRowId(heldSince))
		.where(
			sql<boolean>`not exists (select 1 from ${sql.table(options.lockTable)} as held where held.id = ${options.lockRowId} and held.is_locked = ${heldSince})`,
		)
		.execute()
		.catch(() => undefined);
}

function takesLockInRow(adapter: object): adapter is LockingSqliteAdapter {
	return "takeOverMigrationLock" in adapter && typeof adapter.takeOverMigrationLock === "function";
}

/** See `LockingSqliteAdapter.allowExpiredLeaseTakeOver`; does nothing for other databases. */
export function allowExpiredLeaseTakeOver(
	// eslint-disable-next-line typescript/no-explicit-any -- accepts any Kysely instance
	db: Kysely<any>,
	mayReplay: ReplayCheck,
): void {
	const adapter: object = db.getExecutor().adapter;
	if (takesLockInRow(adapter)) adapter.allowExpiredLeaseTakeOver(mayReplay);
}

/** See `LockingSqliteAdapter.assertMigrationLockHeld`; does nothing for other databases. */
export async function assertMigrationLockHeld(
	// eslint-disable-next-line typescript/no-explicit-any -- accepts any Kysely instance
	db: Kysely<any>,
): Promise<void> {
	const adapter: object = db.getExecutor().adapter;
	if (takesLockInRow(adapter)) await adapter.assertMigrationLockHeld(db);
}

/**
 * Make the next migration run on `db` take over the lock held since
 * `heldSince` (see `LockingSqliteAdapter.takeOverMigrationLock`). Returns false
 * when `db` does not take the migration lock in its table row.
 */
export function armMigrationLockTakeOver(
	// eslint-disable-next-line typescript/no-explicit-any -- accepts any Kysely instance
	db: Kysely<any>,
	heldSince: number,
): boolean {
	const adapter: object = db.getExecutor().adapter;
	if (!takesLockInRow(adapter)) return false;
	adapter.takeOverMigrationLock(heldSince);
	return true;
}

/**
 * When the migration lock was taken, in milliseconds since the epoch, or null
 * when it is free. Only `LockingSqliteAdapter` writes the lock row.
 */
export async function readMigrationLock(
	// eslint-disable-next-line typescript/no-explicit-any -- reads a table outside the Database type
	db: Kysely<any>,
): Promise<number | null> {
	try {
		const row = await db
			.selectFrom(MIGRATION_LOCK_TABLE)
			.select("is_locked")
			.where("id", "=", MIGRATION_LOCK_ID)
			.executeTakeFirst();
		const heldSince = Number(row?.is_locked ?? 0);
		return heldSince > 0 ? heldSince : null;
	} catch (error) {
		if (isMissingTableError(error)) return null;
		throw error;
	}
}

/**
 * Release a lock its holder never released, and remove its lease. The row is
 * cleared only while it still holds `heldSince`, so a lock taken again since it
 * was read stays unless it was taken in that same millisecond.
 */
export async function clearMigrationLock(
	// eslint-disable-next-line typescript/no-explicit-any -- writes a table outside the Database type
	db: Kysely<any>,
	heldSince: number,
): Promise<boolean> {
	const result = await db
		.updateTable(MIGRATION_LOCK_TABLE)
		.set({ is_locked: 0 })
		.where("id", "=", MIGRATION_LOCK_ID)
		.where("is_locked", "=", heldSince)
		.executeTakeFirst();
	if (result.numUpdatedRows === 0n) return false;
	await deleteLease(
		db,
		{ lockTable: MIGRATION_LOCK_TABLE, lockRowId: MIGRATION_LOCK_ID },
		heldSince,
	);
	return true;
}
