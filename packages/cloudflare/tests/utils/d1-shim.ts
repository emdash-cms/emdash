import type { DatabaseSync, SQLInputValue } from "node:sqlite";

import { CompiledQuery, type Kysely } from "kysely";

export interface D1ShimStats {
	/** Round trips: one per statement run and one per batch. */
	requests: number;
	batchSizes: number[];
}

interface D1Result {
	results: Record<string, unknown>[];
	success: true;
	meta: { changes: number; last_row_id: number };
}

interface Executor {
	run(sql: string, params: unknown[]): Promise<D1Result>;
	/** Run `fn` so that every statement it runs commits or rolls back together. */
	atomically<T>(fn: (run: Executor["run"]) => Promise<T>): Promise<T>;
}

interface ShimStatement {
	readonly sql: string;
	readonly params: unknown[];
	bind(...params: unknown[]): ShimStatement;
	all(): Promise<D1Result>;
	run(): Promise<D1Result>;
	first<T = Record<string, unknown>>(column?: string): Promise<T | null>;
}

function runSqlite(db: DatabaseSync, sql: string, params: unknown[]): D1Result {
	const statement = db.prepare(sql);
	const bound = params as SQLInputValue[];
	if (statement.columns().length > 0) {
		return {
			results: statement.all(...bound) as Record<string, unknown>[],
			success: true,
			meta: { changes: 0, last_row_id: 0 },
		};
	}
	const result = statement.run(...bound);
	return {
		results: [],
		success: true,
		meta: { changes: Number(result.changes), last_row_id: Number(result.lastInsertRowid) },
	};
}

/** Runs D1 statements against a `node:sqlite` database. */
export function sqliteExecutor(db: DatabaseSync): Executor {
	return {
		run: async (sql, params) => runSqlite(db, sql, params),
		atomically: async (fn) => {
			db.exec("BEGIN");
			try {
				const result = await fn(async (sql, params) => runSqlite(db, sql, params));
				db.exec("COMMIT");
				return result;
			} catch (error) {
				db.exec("ROLLBACK");
				throw error;
			}
		},
	};
}

async function runKysely(db: Kysely<unknown>, sql: string, params: unknown[]): Promise<D1Result> {
	const result = await db.executeQuery(CompiledQuery.raw(sql, params));
	return {
		results: result.rows as Record<string, unknown>[],
		success: true,
		meta: {
			changes: Number(result.numAffectedRows ?? 0),
			last_row_id: Number(result.insertId ?? 0),
		},
	};
}

/** Runs D1 statements against a Kysely database. */
export function kyselyExecutor(db: Kysely<unknown>): Executor {
	return {
		run: (sql, params) => runKysely(db, sql, params),
		atomically: (fn) =>
			db.transaction().execute((trx) => fn((sql, params) => runKysely(trx, sql, params))),
	};
}

/**
 * A D1 binding over a test database, for running the Cloudflare bridges
 * against real tables. `batch()` runs its statements atomically, as D1 does.
 */
export function createD1Shim(
	executor: Executor,
	stats: D1ShimStats = { requests: 0, batchSizes: [] },
) {
	const statement = (sql: string, params: unknown[] = []): ShimStatement => ({
		sql,
		params,
		bind: (...bound) => statement(sql, bound),
		all: async () => {
			stats.requests++;
			return executor.run(sql, params);
		},
		run: async () => {
			stats.requests++;
			return executor.run(sql, params);
		},
		first: async <T>(column?: string) => {
			stats.requests++;
			const row = (await executor.run(sql, params)).results[0] ?? null;
			if (!row) return null;
			return (column ? row[column] : row) as T;
		},
	});
	return {
		stats,
		prepare: (sql: string) => statement(sql),
		batch: async (statements: ShimStatement[]) => {
			stats.requests++;
			stats.batchSizes.push(statements.length);
			return executor.atomically(async (run) => {
				const results: D1Result[] = [];
				for (const item of statements) results.push(await run(item.sql, item.params));
				return results;
			});
		},
	};
}
