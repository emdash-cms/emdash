import {
	Kysely,
	SqliteAdapter,
	SqliteDriver,
	SqliteIntrospector,
	SqliteQueryCompiler,
	type CompiledQuery,
	type DatabaseConnection,
} from "kysely";

import { runMigrations } from "../../src/database/migrations/runner.js";
import type { Database } from "../../src/database/types.js";
import { openNodeSqliteDatabase } from "../../src/db/node-sqlite-compat.js";

export interface EditorLayoutRace {
	db: Kysely<Database>;
	/** Queue another request's write of a collection's whole `editor_layout`. */
	landBeforeNextLayoutWrite(collection: string, editorLayout: unknown): void;
}

/**
 * An in-memory SQLite database that runs each queued layout write on the same
 * connection just before the next statement that writes to
 * `_emdash_collections` and names `editor_layout`. Used through
 * `asInlineTransaction`, statements run one at a time as on D1, so a queued
 * write is another request's write landing between a read and the write that
 * depends on it.
 */
export async function setupEditorLayoutRace(): Promise<EditorLayoutRace> {
	const queued: CompiledQuery[] = [];
	class RacingDriver extends SqliteDriver {
		override async acquireConnection(): Promise<DatabaseConnection> {
			const connection = await super.acquireConnection();
			return {
				executeQuery: async (query) => {
					const isLayoutWrite =
						query.sql.startsWith('update "_emdash_collections"') &&
						query.sql.includes('"editor_layout"');
					const landing = isLayoutWrite ? queued.shift() : undefined;
					if (landing) await connection.executeQuery(landing);
					return connection.executeQuery(query);
				},
				streamQuery: (query, chunkSize) => connection.streamQuery(query, chunkSize),
			};
		}
	}
	const db = new Kysely<Database>({
		dialect: {
			createAdapter: () => new SqliteAdapter(),
			createDriver: () => new RacingDriver({ database: openNodeSqliteDatabase(":memory:") }),
			createIntrospector: (kysely) => new SqliteIntrospector(kysely),
			createQueryCompiler: () => new SqliteQueryCompiler(),
		},
	});
	await runMigrations(db);
	return {
		db,
		landBeforeNextLayoutWrite(collection: string, editorLayout: unknown) {
			queued.push(
				db
					.updateTable("_emdash_collections")
					.set({ editor_layout: JSON.stringify(editorLayout) })
					.where("slug", "=", collection)
					.compile(),
			);
		},
	};
}
