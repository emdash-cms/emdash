/**
 * Fixtures for read-only mode tests: rows each plugin write capability can
 * target, and turning the mode on and off.
 */

import { sql, type Kysely } from "kysely";

import { CommentRepository } from "../../src/database/repositories/comment.js";
import { ContentRepository } from "../../src/database/repositories/content.js";
import { MediaRepository } from "../../src/database/repositories/media.js";
import type { Database } from "../../src/database/types.js";
import { READ_ONLY_OPTION } from "../../src/read-only.js";

export const SITE_READ_ONLY_ERROR = {
	code: "SITE_READ_ONLY",
	message: "This site is read-only",
} as const;

export async function freezeSite(
	db: Kysely<Database>,
	state: { message?: string | null; enabledAt?: string; enabledBy?: string } = {},
): Promise<void> {
	const value = JSON.stringify({
		message: null,
		enabledAt: new Date().toISOString(),
		enabledBy: "user-1",
		...state,
	});
	await sql`INSERT INTO options (name, value) VALUES (${READ_ONLY_OPTION}, ${value})`.execute(db);
}

export async function unfreezeSite(db: Kysely<Database>): Promise<void> {
	await sql`DELETE FROM options WHERE name = ${READ_ONLY_OPTION}`.execute(db);
}

export interface PluginWriteTargets {
	postId: string;
	commentId: string;
	mediaId: string;
}

/** A post with a pending comment, and a ready media item. Needs the `post` collection. */
export async function seedPluginWriteTargets(db: Kysely<Database>): Promise<PluginWriteTargets> {
	const post = await new ContentRepository(db).create({
		type: "post",
		slug: "frozen-post",
		data: { title: "Frozen" },
	});
	const comment = await new CommentRepository(db).create({
		collection: "post",
		contentId: post.id,
		authorName: "Ana",
		authorEmail: "ana@example.com",
		body: "Hello",
		status: "pending",
	});
	const media = await new MediaRepository(db).create({
		filename: "photo.jpg",
		mimeType: "image/jpeg",
		storageKey: "photo.jpg",
		status: "ready",
	});
	return { postId: post.id, commentId: comment.id, mediaId: media.id };
}

/** The capabilities a plugin needs for every write the bridges offer. */
export const PLUGIN_WRITE_CAPABILITIES = [
	"content:read",
	"content:write",
	"comments:read",
	"comments:moderate",
	"media:read",
	"media:write",
	"media:metadata:write",
	"redirects:read",
	"redirects:write",
	"taxonomies:read",
	"taxonomies:write",
];
