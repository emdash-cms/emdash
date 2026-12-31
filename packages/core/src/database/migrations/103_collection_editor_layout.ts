import type { Kysely } from "kysely";

import { columnExists } from "../dialect-helpers.js";

/**
 * Migration: per-collection editor layout.
 *
 * Adds `editor_layout` to `_emdash_collections`: JSON describing where each
 * field shows in the content editor. NULL means the defaults apply.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
	if (!(await columnExists(db, "_emdash_collections", "editor_layout"))) {
		await db.schema.alterTable("_emdash_collections").addColumn("editor_layout", "text").execute();
	}
}

export async function down(db: Kysely<unknown>): Promise<void> {
	if (await columnExists(db, "_emdash_collections", "editor_layout")) {
		await db.schema.alterTable("_emdash_collections").dropColumn("editor_layout").execute();
	}
}
