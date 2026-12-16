import type { Actor } from "@emdash-cms/auth";
import { hasPermission } from "@emdash-cms/auth";
import type { Kysely } from "kysely";
import { sql } from "kysely";

import { after } from "../../after.js";
import {
	PreviewLinkRepository,
	type PreviewLink,
} from "../../database/repositories/preview-links.js";
import { InvalidCursorError } from "../../database/repositories/types.js";
import type { Database } from "../../database/types.js";
import { validateIdentifier } from "../../database/validate.js";
import {
	getPreviewLinkSettings,
	isValidPreviewLinkSettings,
	setPreviewLinkSettings,
	type PreviewLinkSettings,
} from "../../preview/link-settings.js";
import { createPreviewLinkToken, parseLifetime } from "../../preview/links.js";
import { buildPreviewUrl } from "../../preview/urls.js";
import { chunks, SQL_BATCH_SIZE } from "../../utils/chunks.js";
import { ErrorCode } from "../errors.js";
import type { ApiResult } from "../types.js";

/** Links stay in the table this long after they stop working, then cleanup removes them. */
const RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
/** A reused link may outlast the requested lifetime by this much, the time between two requests. */
const REUSE_TOLERANCE_MS = 60 * 1000;
const CLEANUP_BATCH = 1000;

export interface PreviewLinkItem {
	id: string;
	/** `null` for a link the Preview button made. */
	label: string | null;
	createdBy: { id: string; name: string | null };
	createdAt: string;
	expiresAt: string;
	lastViewedAt: string | null;
	viewCount: number;
	/** `null` unless the caller may manage the link: holding the URL keeps draft access after its creator loses theirs. */
	url: string | null;
	/** Whether the caller may extend or turn off this link. */
	canManage: boolean;
}

export interface PreviewLinkEntry {
	collection: string;
	entryId: string;
	/** The site origin links are built on. Without it, link URLs are site-relative. */
	origin?: string;
	/** Site path that serves the entry, without `_preview`. */
	path: string;
}

export interface PreviewLinkSiteItem extends Omit<PreviewLinkItem, "url"> {
	entry: {
		collection: string;
		collectionLabel: string;
		id: string;
		title: string | null;
	};
}

function canManage(actor: Actor, link: PreviewLink): boolean {
	return link.createdBy === actor.id || hasPermission(actor, "content:edit_any");
}

async function toItem(
	link: PreviewLink,
	entry: PreviewLinkEntry,
	actor: Actor,
	secret: string,
): Promise<PreviewLinkItem> {
	const manageable = canManage(actor, link);
	const token = manageable
		? await createPreviewLinkToken(link.id, `${entry.collection}:${entry.entryId}`, secret)
		: null;
	return {
		id: link.id,
		label: link.label,
		createdBy: { id: link.createdBy, name: link.createdByName },
		createdAt: link.createdAt,
		expiresAt: link.expiresAt,
		lastViewedAt: link.lastViewedAt,
		viewCount: link.viewCount,
		url: token ? buildPreviewUrl({ path: entry.path, token, baseUrl: entry.origin }) : null,
		canManage: manageable,
	};
}

function failure(code: string, message: string): ApiResult<never> {
	return { success: false, error: { code, message } };
}

function unexpected(error: unknown, message: string): ApiResult<never> {
	console.error(`[preview-links] ${message}:`, error);
	return failure(ErrorCode.PREVIEW_LINK_ERROR, message);
}

/** The lifetime in seconds a request asks for, or an error result. */
function resolveLifetime(
	expiresIn: string | number | undefined,
	settings: PreviewLinkSettings,
): number | ApiResult<never> {
	if (expiresIn === undefined) return settings.defaultLifetime;
	const seconds = parseLifetime(expiresIn);
	if (seconds === null || seconds > settings.maxLifetime) {
		return failure(
			ErrorCode.VALIDATION_ERROR,
			`expiresIn must be a duration such as "1h" or a whole number of seconds, up to ${formatDays(settings.maxLifetime)}`,
		);
	}
	return seconds;
}

function formatDays(seconds: number): string {
	const hours = seconds / 3600;
	if (hours < 24) return hours === 1 ? "1 hour" : `${hours} hours`;
	const days = hours / 24;
	return days === 1 ? "1 day" : `${days} days`;
}

function scheduleCleanup(db: Kysely<Database>, now: Date): void {
	after(async () => {
		try {
			await new PreviewLinkRepository(db).deleteStale(
				new Date(now.getTime() - RETENTION_MS),
				CLEANUP_BATCH,
			);
		} catch (error) {
			console.error("[preview-links] cleanup failed:", error);
		}
	});
}

export async function handlePreviewLinkList(
	db: Kysely<Database>,
	input: { entry: PreviewLinkEntry; actor: Actor; secret: string },
): Promise<ApiResult<{ items: PreviewLinkItem[]; settings: PreviewLinkSettings }>> {
	try {
		const [links, settings] = await Promise.all([
			new PreviewLinkRepository(db).listActiveForEntry(
				input.entry.collection,
				input.entry.entryId,
				new Date(),
			),
			getPreviewLinkSettings(db),
		]);
		const items = await Promise.all(
			links.map((link) => toItem(link, input.entry, input.actor, input.secret)),
		);
		return { success: true, data: { items, settings } };
	} catch (error) {
		return unexpected(error, "Failed to list preview links");
	}
}

/**
 * Creates a link for the entry. With `reuse`, returns the caller's own
 * unlabelled link instead while more than half the requested lifetime is left
 * and it doesn't outlast that lifetime, so pressing Preview again doesn't add
 * a row each time.
 */
export async function handlePreviewLinkCreate(
	db: Kysely<Database>,
	input: {
		entry: PreviewLinkEntry;
		actor: Actor;
		secret: string;
		label?: string | null;
		expiresIn?: string | number;
		reuse?: boolean;
	},
): Promise<ApiResult<{ link: PreviewLinkItem }>> {
	try {
		const settings = await getPreviewLinkSettings(db);
		const lifetime = resolveLifetime(input.expiresIn, settings);
		if (typeof lifetime !== "number") return lifetime;

		const repo = new PreviewLinkRepository(db);
		const now = new Date();
		const label = input.label?.trim() || null;

		if (input.reuse && !label) {
			const reusable = await repo.findReusable({
				collection: input.entry.collection,
				entryId: input.entry.entryId,
				createdBy: input.actor.id,
				expiresAfter: new Date(now.getTime() + (lifetime * 1000) / 2),
				expiresBy: new Date(now.getTime() + lifetime * 1000 + REUSE_TOLERANCE_MS),
			});
			if (reusable) {
				return {
					success: true,
					data: { link: await toItem(reusable, input.entry, input.actor, input.secret) },
				};
			}
		}

		const link = await repo.create({
			collection: input.entry.collection,
			entryId: input.entry.entryId,
			label,
			createdBy: input.actor.id,
			expiresAt: new Date(now.getTime() + lifetime * 1000),
			now,
		});
		scheduleCleanup(db, now);
		return {
			success: true,
			data: { link: await toItem(link, input.entry, input.actor, input.secret) },
		};
	} catch (error) {
		return unexpected(error, "Failed to create preview link");
	}
}

async function findManageableLink(
	repo: PreviewLinkRepository,
	linkId: string,
	actor: Actor,
): Promise<PreviewLink | ApiResult<never>> {
	const link = await repo.findById(linkId);
	if (!link) return failure(ErrorCode.NOT_FOUND, "Preview link not found");
	if (!canManage(actor, link)) {
		return failure(
			ErrorCode.FORBIDDEN,
			"Only the person who made a link or an editor can change it",
		);
	}
	return link;
}

/** Moves an active link's expiry to its lifetime from now, and never earlier than it was. */
export async function handlePreviewLinkExtend(
	db: Kysely<Database>,
	input: { linkId: string; actor: Actor; expiresIn?: string | number },
): Promise<ApiResult<{ id: string; expiresAt: string }>> {
	try {
		const repo = new PreviewLinkRepository(db);
		const link = await findManageableLink(repo, input.linkId, input.actor);
		if ("success" in link) return link;

		const settings = await getPreviewLinkSettings(db);
		const lifetime = resolveLifetime(input.expiresIn, settings);
		if (typeof lifetime !== "number") return lifetime;

		const now = new Date();
		const expiresAt = new Date(
			Math.max(now.getTime() + lifetime * 1000, Date.parse(link.expiresAt)),
		);
		if (!(await repo.extend(link.id, expiresAt, now))) {
			return failure(ErrorCode.INVALID_STATE, "This link has expired or was turned off");
		}
		return { success: true, data: { id: link.id, expiresAt: expiresAt.toISOString() } };
	} catch (error) {
		return unexpected(error, "Failed to extend preview link");
	}
}

export async function handlePreviewLinkRevoke(
	db: Kysely<Database>,
	input: { linkId: string; actor: Actor },
): Promise<ApiResult<{ id: string }>> {
	try {
		const repo = new PreviewLinkRepository(db);
		const link = await findManageableLink(repo, input.linkId, input.actor);
		if ("success" in link) return link;
		await repo.revoke(link.id, input.actor.id, new Date());
		return { success: true, data: { id: link.id } };
	} catch (error) {
		return unexpected(error, "Failed to turn off preview link");
	}
}

export async function handlePreviewLinksRevokeForEntry(
	db: Kysely<Database>,
	input: { collection: string; entryId: string; actor: Actor },
): Promise<ApiResult<{ count: number }>> {
	try {
		const count = await new PreviewLinkRepository(db).revokeForEntry(
			input.collection,
			input.entryId,
			input.actor.id,
			new Date(),
		);
		return { success: true, data: { count } };
	} catch (error) {
		return unexpected(error, "Failed to turn off preview links");
	}
}

export async function handlePreviewLinksRevokeAll(
	db: Kysely<Database>,
	input: { actor: Actor },
): Promise<ApiResult<{ count: number }>> {
	try {
		const count = await new PreviewLinkRepository(db).revokeAll(input.actor.id, new Date());
		return { success: true, data: { count } };
	} catch (error) {
		return unexpected(error, "Failed to turn off preview links");
	}
}

export async function handlePreviewLinkSiteList(
	db: Kysely<Database>,
	input: { actor: Actor; cursor?: string; limit?: number },
): Promise<ApiResult<{ items: PreviewLinkSiteItem[]; nextCursor?: string; total: number }>> {
	try {
		const repo = new PreviewLinkRepository(db);
		const now = new Date();
		const limit = Math.min(Math.max(input.limit ?? 50, 1), 100);
		const [page, total] = await Promise.all([
			repo.listActive({ now, limit, cursor: input.cursor }),
			repo.countActive(now),
		]);
		const titles = await fetchEntryTitles(db, page.items);
		const items = page.items.map((link) => {
			const entry = titles.get(`${link.collection}:${link.entryId}`);
			return {
				id: link.id,
				label: link.label,
				createdBy: { id: link.createdBy, name: link.createdByName },
				createdAt: link.createdAt,
				expiresAt: link.expiresAt,
				lastViewedAt: link.lastViewedAt,
				viewCount: link.viewCount,
				canManage: canManage(input.actor, link),
				entry: {
					collection: link.collection,
					collectionLabel: entry?.collectionLabel ?? link.collection,
					id: link.entryId,
					title: entry?.title ?? null,
				},
			};
		});
		return { success: true, data: { items, nextCursor: page.nextCursor, total } };
	} catch (error) {
		if (error instanceof InvalidCursorError) {
			return failure(ErrorCode.INVALID_CURSOR, error.message);
		}
		return unexpected(error, "Failed to list preview links");
	}
}

/** Display titles for the entries `links` open, keyed by `collection:entryId`. */
async function fetchEntryTitles(
	db: Kysely<Database>,
	links: PreviewLink[],
): Promise<Map<string, { collectionLabel: string; title: string | null }>> {
	const result = new Map<string, { collectionLabel: string; title: string | null }>();
	const idsByCollection = new Map<string, string[]>();
	for (const link of links) {
		const ids = idsByCollection.get(link.collection) ?? [];
		ids.push(link.entryId);
		idsByCollection.set(link.collection, ids);
	}
	if (idsByCollection.size === 0) return result;

	const collections = await db
		.selectFrom("_emdash_collections as c")
		.leftJoin("_emdash_fields as f", (join) =>
			join
				.onRef("f.collection_id", "=", "c.id")
				.on((eb) => eb("f.slug", "=", eb.fn.coalesce("c.title_field", eb.val("title")))),
		)
		.select(["c.slug", "c.label", "f.slug as title_field"])
		.where("c.slug", "in", [...idsByCollection.keys()])
		.execute();

	await Promise.all(
		collections.map(async (collection) => {
			const ids = idsByCollection.get(collection.slug) ?? [];
			validateIdentifier(collection.slug);
			if (collection.title_field) validateIdentifier(collection.title_field);
			const titleExpr = collection.title_field
				? sql<string>`COALESCE(${sql.ref(collection.title_field)}, slug, id)`
				: sql<string>`COALESCE(slug, id)`;
			for (const batch of chunks(ids, SQL_BATCH_SIZE)) {
				// oxlint-disable-next-line no-await-in-loop -- one statement per batch keeps D1 under its bind limit
				const rows = await sql<{ id: string; title: string | null }>`
					SELECT id, ${titleExpr} AS title
					FROM ${sql.ref(`ec_${collection.slug}`)}
					WHERE id IN (${sql.join(batch)})
				`.execute(db);
				for (const row of rows.rows) {
					result.set(`${collection.slug}:${row.id}`, {
						collectionLabel: collection.label,
						title: row.title,
					});
				}
			}
		}),
	);
	return result;
}

export async function handlePreviewLinkSettingsGet(
	db: Kysely<Database>,
): Promise<ApiResult<PreviewLinkSettings & { activeCount: number }>> {
	try {
		const [settings, activeCount] = await Promise.all([
			getPreviewLinkSettings(db),
			new PreviewLinkRepository(db).countActive(new Date()),
		]);
		return { success: true, data: { ...settings, activeCount } };
	} catch (error) {
		return unexpected(error, "Failed to read preview link settings");
	}
}

export async function handlePreviewLinkSettingsUpdate(
	db: Kysely<Database>,
	settings: PreviewLinkSettings,
): Promise<ApiResult<PreviewLinkSettings>> {
	if (!isValidPreviewLinkSettings(settings)) {
		return failure(
			ErrorCode.VALIDATION_ERROR,
			"Choose offered lifetimes, with the default no longer than the maximum",
		);
	}
	try {
		await setPreviewLinkSettings(db, settings);
		return { success: true, data: settings };
	} catch (error) {
		return unexpected(error, "Failed to save preview link settings");
	}
}
