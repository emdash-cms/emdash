import { sql, type Compilable, type Insertable, type Kysely, type SqlBool } from "kysely";

import {
	assertStorageKey,
	assertStorageRevision,
	serializeConditionalValue,
} from "../../plugins/conditional-storage.js";
import type {
	VersionedValue,
	ConditionalWriteResult,
	ConditionalDeleteResult,
} from "../../plugins/types.js";
import { executeAtomicBatchIfSupported } from "../dialect-helpers.js";
import type { Database, OptionTable } from "../types.js";

interface OptionWriteStatement extends Compilable {
	execute(): Promise<unknown>;
}

function escapeLike(value: string): string {
	return value.replaceAll("\\", "\\\\").replaceAll("%", "\\%").replaceAll("_", "\\_");
}

/**
 * Options repository for key-value settings storage
 *
 * Used for site settings, plugin configuration, and other arbitrary key-value data.
 * Values are stored as JSON for flexibility.
 */
export class OptionsRepository {
	constructor(private db: Kysely<Database>) {}

	/**
	 * Get an option value
	 */
	async get<T = unknown>(name: string): Promise<T | null> {
		const row = await this.db
			.selectFrom("options")
			.select("value")
			.where("name", "=", name)
			.executeTakeFirst();

		if (!row) return null;
		// eslint-disable-next-line typescript/no-unsafe-type-assertion -- JSON.parse returns any; generic callers provide T
		return JSON.parse(row.value) as T;
	}

	/**
	 * Get an option value with a default
	 */
	async getOrDefault<T>(name: string, defaultValue: T): Promise<T> {
		const value = await this.get<T>(name);
		return value ?? defaultValue;
	}

	/**
	 * Set an option value (creates or updates)
	 */
	async set<T = unknown>(name: string, value: T): Promise<void> {
		await this.setVersioned(name, value);
	}

	async setVersioned<T = unknown>(name: string, value: T): Promise<string> {
		const revision = crypto.randomUUID();
		const row: Insertable<OptionTable> = {
			name,
			value: JSON.stringify(value),
			revision,
		};

		// Upsert: insert or replace
		await this.db
			.insertInto("options")
			.values(row)
			.onConflict((oc) =>
				oc.column("name").doUpdateSet({ value: row.value, revision: row.revision }),
			)
			.execute();
		return revision;
	}

	/**
	 * Set an option value only if no row with that name exists. Atomic at the
	 * database level via INSERT ... ON CONFLICT DO NOTHING, so concurrent
	 * callers can't race past the check.
	 *
	 * Returns true when the row was inserted, false when a row already
	 * existed (regardless of its value — even an empty string or null).
	 */
	async setIfAbsent<T = unknown>(name: string, value: T): Promise<boolean> {
		const row: Insertable<OptionTable> = {
			name,
			value: JSON.stringify(value),
			revision: crypto.randomUUID(),
		};

		const result = await this.db
			.insertInto("options")
			.values(row)
			.onConflict((oc) => oc.column("name").doNothing())
			.executeTakeFirst();

		// SQLite reports numInsertedOrUpdatedRows; Postgres reports the same.
		// When the ON CONFLICT branch fires and does nothing, the count is 0.
		return (result.numInsertedOrUpdatedRows ?? 0n) > 0n;
	}

	async getVersioned<T = unknown>(name: string): Promise<VersionedValue<T> | null> {
		assertStorageKey(name, 2048);
		const row = await this.db
			.selectFrom("options")
			.select(["value", "revision"])
			.where("name", "=", name)
			.executeTakeFirst();
		if (!row) return null;
		return { value: JSON.parse(row.value), revision: row.revision };
	}

	async compareAndSet(
		name: string,
		expectedRevision: string | null,
		value: unknown,
	): Promise<ConditionalWriteResult> {
		assertStorageKey(name, 2048);
		if (expectedRevision !== null) assertStorageRevision(expectedRevision);
		const serialized = serializeConditionalValue(value);
		const revision = crypto.randomUUID();
		const row =
			expectedRevision === null
				? await this.db
						.insertInto("options")
						.values({ name, value: serialized, revision })
						.onConflict((oc) => oc.column("name").doNothing())
						.returning("revision")
						.executeTakeFirst()
				: await this.db
						.updateTable("options")
						.set({ value: serialized, revision })
						.where("name", "=", name)
						.where("revision", "=", expectedRevision)
						.returning("revision")
						.executeTakeFirst();
		return row ? { applied: true, revision: row.revision } : { applied: false };
	}

	async compareAndDelete(name: string, expectedRevision: string): Promise<ConditionalDeleteResult> {
		assertStorageKey(name, 2048);
		assertStorageRevision(expectedRevision);
		const row = await this.db
			.deleteFrom("options")
			.where("name", "=", name)
			.where("revision", "=", expectedRevision)
			.returning("name")
			.executeTakeFirst();
		return { applied: row !== undefined };
	}

	/**
	 * Delete an option
	 */
	async delete(name: string): Promise<boolean> {
		const result = await this.db.deleteFrom("options").where("name", "=", name).executeTakeFirst();

		return (result.numDeletedRows ?? 0) > 0;
	}

	/**
	 * Delete multiple options in one statement.
	 */
	async deleteMany(names: string[]): Promise<number> {
		if (names.length === 0) return 0;
		const result = await this.db
			.deleteFrom("options")
			.where("name", "in", names)
			.executeTakeFirst();
		return Number(result.numDeletedRows ?? 0);
	}

	/**
	 * Check if an option exists
	 */
	async exists(name: string): Promise<boolean> {
		const row = await this.db
			.selectFrom("options")
			.select("name")
			.where("name", "=", name)
			.executeTakeFirst();

		return !!row;
	}

	/**
	 * Get multiple options at once
	 */
	async getMany<T = unknown>(names: string[]): Promise<Map<string, T>> {
		if (names.length === 0) return new Map();

		const rows = await this.db
			.selectFrom("options")
			.select(["name", "value"])
			.where("name", "in", names)
			.execute();

		const result = new Map<string, T>();
		for (const row of rows) {
			// eslint-disable-next-line typescript/no-unsafe-type-assertion -- JSON.parse returns any; generic callers provide T
			result.set(row.name, JSON.parse(row.value) as T);
		}
		return result;
	}

	/**
	 * Set multiple options at once
	 */
	async setMany<T = unknown>(options: Record<string, T>): Promise<void> {
		await this.writeMany(options);
	}

	/**
	 * Set and delete options as one atomic batch on adapters that support it.
	 */
	async writeMany<T = unknown>(
		options: Record<string, T>,
		deletions: string[] = [],
	): Promise<void> {
		const statements: OptionWriteStatement[] = Object.entries(options).map(([name, value]) => {
			const row: Insertable<OptionTable> = {
				name,
				value: JSON.stringify(value),
				revision: crypto.randomUUID(),
			};
			return this.db
				.insertInto("options")
				.values(row)
				.onConflict((oc) =>
					oc.column("name").doUpdateSet({ value: row.value, revision: row.revision }),
				);
		});

		if (deletions.length > 0) {
			statements.push(this.db.deleteFrom("options").where("name", "in", deletions));
		}
		if (statements.length === 0) return;

		const results = await executeAtomicBatchIfSupported(this.db, statements);
		if (results !== null) return;

		for (const statement of statements) {
			await statement.execute();
		}
	}

	/**
	 * Get all options (use sparingly)
	 */
	async getAll(): Promise<Map<string, unknown>> {
		const rows = await this.db.selectFrom("options").select(["name", "value"]).execute();

		const result = new Map<string, unknown>();
		for (const row of rows) {
			result.set(row.name, JSON.parse(row.value));
		}
		return result;
	}

	/**
	 * Get all options matching a prefix
	 */
	async getByPrefix<T = unknown>(
		prefix: string,
		options: { limit?: number } = {},
	): Promise<Map<string, T>> {
		const pattern = `${escapeLike(prefix)}%`;
		let query = this.db
			.selectFrom("options")
			.select(["name", "value"])
			.where(sql<SqlBool>`name LIKE ${pattern} ESCAPE '\\'`)
			.orderBy("name", "asc");
		if (options.limit !== undefined) query = query.limit(Math.max(0, options.limit));
		const rows = await query.execute();

		const result = new Map<string, T>();
		for (const row of rows) {
			// eslint-disable-next-line typescript/no-unsafe-type-assertion -- JSON.parse returns any; generic callers provide T
			result.set(row.name, JSON.parse(row.value) as T);
		}
		return result;
	}

	async getVersionedByPrefix<T = unknown>(
		prefix: string,
		options: { limit?: number } = {},
	): Promise<Map<string, VersionedValue<T>>> {
		const pattern = `${escapeLike(prefix)}%`;
		let query = this.db
			.selectFrom("options")
			.select(["name", "value", "revision"])
			.where(sql<SqlBool>`name LIKE ${pattern} ESCAPE '\\'`)
			.orderBy("name", "asc");
		if (options.limit !== undefined) query = query.limit(Math.max(0, options.limit));
		const rows = await query.execute();

		const result = new Map<string, VersionedValue<T>>();
		for (const row of rows) {
			// eslint-disable-next-line typescript/no-unsafe-type-assertion -- JSON.parse returns any; generic callers provide T
			result.set(row.name, { value: JSON.parse(row.value) as T, revision: row.revision });
		}
		return result;
	}

	async countByPrefix(prefix: string): Promise<number> {
		const pattern = `${escapeLike(prefix)}%`;
		const row = await this.db
			.selectFrom("options")
			.select((eb) => eb.fn.countAll<number>().as("count"))
			.where(sql<SqlBool>`name LIKE ${pattern} ESCAPE '\\'`)
			.executeTakeFirst();
		return Number(row?.count ?? 0);
	}

	/**
	 * Delete all options matching a prefix
	 */
	async deleteByPrefix(prefix: string): Promise<number> {
		const pattern = `${escapeLike(prefix)}%`;
		const result = await this.db
			.deleteFrom("options")
			.where(sql<SqlBool>`name LIKE ${pattern} ESCAPE '\\'`)
			.executeTakeFirst();

		return Number(result.numDeletedRows ?? 0);
	}
}
