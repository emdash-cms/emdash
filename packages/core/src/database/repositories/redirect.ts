import { sql, type Kysely } from "kysely";
import { ulid } from "ulidx";

import { getBasePath } from "../../api/public-url.js";
import { interpolateUrlPattern } from "../../i18n/resolve.js";
import { isSiteRelativeDestination } from "../../redirects/destination.js";
import {
	compilePattern,
	matchPattern,
	interpolateDestination,
	isPattern,
	validatePattern,
} from "../../redirects/patterns.js";
import { REDIRECT_STATUSES } from "../../redirects/status.js";
import { currentTimestampValue, isPostgres } from "../dialect-helpers.js";
import type { Database, RedirectTable } from "../types.js";
import { encodeCursor, decodeCursor, type FindManyResult } from "./types.js";

// ---------------------------------------------------------------------------
// Bounded 404 logging
// ---------------------------------------------------------------------------

/**
 * Hard cap on rows stored in `_emdash_404_log`. Scheduled maintenance evicts
 * the oldest rows by `last_seen_at` without adding a read-amplifying count to
 * the anonymous request path.
 */
export const MAX_404_LOG_ROWS = 10_000;

/** Max stored length for the `Referer` header — truncated on insert. */
export const REFERRER_MAX_LENGTH = 512;

/** Max stored length for the `User-Agent` header — truncated on insert. */
export const USER_AGENT_MAX_LENGTH = 256;

/**
 * Longest request path the 404 log records. The path is the log's unique key
 * and the source of a redirect created from an entry, so a longer one is
 * skipped rather than truncated into a path nobody requested.
 */
export const NOT_FOUND_PATH_MAX_LENGTH = 2048;

/** Pattern to escape LIKE wildcards: %, _, and backslash */
const LIKE_ESCAPE_RE = /[\\%_]/g;

/**
 * Truncate a header-derived string to `max` chars, preserving `null`/`undefined`
 * as `null`. Empty strings stay empty (the caller decides whether to coerce).
 */
function truncateOrNull(value: string | null | undefined, max: number): string | null {
	if (value === null || value === undefined) return null;
	return value.length > max ? value.slice(0, max) : value;
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface Redirect {
	id: string;
	source: string;
	destination: string;
	type: number;
	isPattern: boolean;
	enabled: boolean;
	hits: number;
	lastHitAt: string | null;
	groupName: string | null;
	auto: boolean;
	createdAt: string;
	updatedAt: string;
}

export interface CreateRedirectInput {
	source: string;
	destination: string;
	type?: number;
	isPattern?: boolean;
	enabled?: boolean;
	groupName?: string | null;
	auto?: boolean;
}

export interface UpdateRedirectInput {
	source?: string;
	destination?: string;
	type?: number;
	isPattern?: boolean;
	enabled?: boolean;
	groupName?: string | null;
}

export interface NotFoundEntry {
	id: string;
	path: string;
	referrer: string | null;
	userAgent: string | null;
	ip: string | null;
	createdAt: string;
}

export interface NotFoundSummary {
	path: string;
	count: number;
	lastSeen: string;
	topReferrer: string | null;
}

export interface RedirectMatch {
	redirect: Redirect;
	resolvedDestination: string;
}

export interface VersionedRedirectRecord {
	redirect: Redirect;
	configRevision: string;
}

export class RedirectWriteBusyError extends Error {
	override readonly name = "RedirectWriteBusyError";
}

export interface RedirectWriteFence {
	token: string;
	generation: number;
}

const REDIRECT_WRITE_LOCK_ID = 1;
const REDIRECT_WRITE_LEASE_MS = 30_000;
const REDIRECT_WRITE_LOCK_ATTEMPTS = 5;
const POSTGRES_REDIRECT_LOCK_KEY = 1_168_624_763;

/** The forms of `path` the redirect middleware treats as the same request path. */
export function redirectPathVariants(path: string): string[] {
	const bare = path.length > 1 && path.endsWith("/") ? path.slice(0, -1) : path;
	return bare === "/" ? [bare] : [bare, `${bare}/`];
}

// ---------------------------------------------------------------------------
// Row mapping
// ---------------------------------------------------------------------------

function rowToRedirect(row: RedirectTable): Redirect {
	return {
		id: row.id,
		source: row.source,
		destination: row.destination,
		type: row.type,
		isPattern: row.is_pattern === 1,
		enabled: row.enabled === 1,
		hits: row.hits,
		lastHitAt: row.last_hit_at,
		groupName: row.group_name,
		auto: row.auto === 1,
		createdAt: row.created_at,
		updatedAt: row.updated_at,
	};
}

// ---------------------------------------------------------------------------
// Repository
// ---------------------------------------------------------------------------

export class RedirectRepository {
	constructor(readonly db: Kysely<Database>) {}

	// --- CRUD ---------------------------------------------------------------

	async findById(id: string): Promise<Redirect | null> {
		return (await this.findVersionedById(id))?.redirect ?? null;
	}

	async findVersionedById(id: string): Promise<VersionedRedirectRecord | null> {
		const row = await this.db
			.selectFrom("_emdash_redirects")
			.selectAll()
			.where("id", "=", id)
			.executeTakeFirst();
		return row ? { redirect: rowToRedirect(row), configRevision: row.config_revision } : null;
	}

	async findBySource(source: string): Promise<Redirect | null> {
		const row = await this.db
			.selectFrom("_emdash_redirects")
			.selectAll()
			.where("source", "=", source)
			.executeTakeFirst();
		return row ? rowToRedirect(row) : null;
	}

	async findConfigRevision(id: string): Promise<string | null> {
		const row = await this.db
			.selectFrom("_emdash_redirects")
			.select("config_revision")
			.where("id", "=", id)
			.executeTakeFirst();
		return row?.config_revision ?? null;
	}

	async withWriteLock<T>(
		action: (fence: RedirectWriteFence, repository: RedirectRepository) => Promise<T>,
	): Promise<T> {
		if (isPostgres(this.db)) {
			if (this.db.isTransaction) {
				await sql`SELECT pg_advisory_xact_lock(${POSTGRES_REDIRECT_LOCK_KEY})`.execute(this.db);
				return this.withLease(action);
			}
			return this.db.transaction().execute(async (transaction) => {
				await sql`SELECT pg_advisory_xact_lock(${POSTGRES_REDIRECT_LOCK_KEY})`.execute(transaction);
				const repository = new RedirectRepository(transaction);
				return repository.withLease(action);
			});
		}
		return this.withLease(action);
	}

	private async withLease<T>(
		action: (fence: RedirectWriteFence, repository: RedirectRepository) => Promise<T>,
	): Promise<T> {
		const token = ulid();
		let fence: RedirectWriteFence | undefined;
		for (let attempt = 0; attempt < REDIRECT_WRITE_LOCK_ATTEMPTS; attempt++) {
			const now = Date.now();
			const result = await this.db
				.insertInto("_emdash_redirect_write_lock")
				.values({
					id: REDIRECT_WRITE_LOCK_ID,
					token,
					expires_at: now + REDIRECT_WRITE_LEASE_MS,
					generation: 1,
				})
				.onConflict((oc) =>
					oc
						.column("id")
						.doUpdateSet({
							token,
							expires_at: now + REDIRECT_WRITE_LEASE_MS,
							generation: sql`${sql.ref("_emdash_redirect_write_lock.generation")} + 1`,
						})
						.where((eb) =>
							eb.or([
								eb("_emdash_redirect_write_lock.token", "=", ""),
								eb("_emdash_redirect_write_lock.expires_at", "<", now),
							]),
						),
				)
				.returning("generation")
				.executeTakeFirst();
			if (result) {
				fence = { token, generation: result.generation };
				break;
			}
			await new Promise((resolve) => setTimeout(resolve, 10 * 2 ** attempt));
		}
		if (!fence) {
			throw new RedirectWriteBusyError("Another redirect change is in progress");
		}
		try {
			return await action(fence, this);
		} finally {
			try {
				await this.db
					.updateTable("_emdash_redirect_write_lock")
					.set({ token: "", expires_at: 0 })
					.where("id", "=", REDIRECT_WRITE_LOCK_ID)
					.where("token", "=", token)
					.execute();
			} catch (error) {
				console.error("Failed to release redirect write lock:", error);
			}
		}
	}

	async findMany(opts: {
		cursor?: string;
		limit?: number;
		search?: string;
		group?: string;
		enabled?: boolean;
		auto?: boolean;
	}): Promise<FindManyResult<Redirect>> {
		const limit = Math.min(Math.max(opts.limit ?? 50, 1), 100);

		let query = this.db
			.selectFrom("_emdash_redirects")
			.selectAll()
			.orderBy("created_at", "desc")
			.orderBy("id", "desc")
			.limit(limit + 1);

		if (opts.search) {
			// Escape LIKE wildcards in the search term to prevent injection.
			// Must include ESCAPE clause for SQLite to recognize backslash as escape char.
			const escaped = opts.search.replace(LIKE_ESCAPE_RE, (c) => `\\${c}`);
			const term = `%${escaped}%`;
			query = query.where((eb) =>
				eb.or([
					sql<boolean>`source LIKE ${term} ESCAPE '\\'`,
					sql<boolean>`destination LIKE ${term} ESCAPE '\\'`,
				]),
			);
		}

		if (opts.group !== undefined) {
			query = query.where("group_name", "=", opts.group);
		}

		if (opts.enabled !== undefined) {
			query = query.where("enabled", "=", opts.enabled ? 1 : 0);
		}

		if (opts.auto !== undefined) {
			query = query.where("auto", "=", opts.auto ? 1 : 0);
		}

		if (opts.cursor) {
			const decoded = decodeCursor(opts.cursor);
			query = query.where((eb) =>
				eb.or([
					eb("created_at", "<", decoded.orderValue),
					eb.and([eb("created_at", "=", decoded.orderValue), eb("id", "<", decoded.id)]),
				]),
			);
		}

		const rows = await query.execute();
		const items = rows.slice(0, limit).map(rowToRedirect);
		const result: FindManyResult<Redirect> = { items };

		if (rows.length > limit) {
			const last = items.at(-1)!;
			result.nextCursor = encodeCursor(last.createdAt, last.id);
		}

		return result;
	}

	async create(input: CreateRedirectInput, fence?: RedirectWriteFence): Promise<Redirect> {
		if (!fence) {
			return this.withWriteLock((currentFence, repository) =>
				repository.create(input, currentFence),
			);
		}
		const id = ulid();
		const now = new Date().toISOString();
		const patternFlag = input.isPattern ?? isPattern(input.source);

		const result = await this.db
			.insertInto("_emdash_redirects")
			.columns([
				"id",
				"source",
				"destination",
				"type",
				"is_pattern",
				"enabled",
				"hits",
				"last_hit_at",
				"group_name",
				"auto",
				"config_revision",
				"source_guard",
				"write_generation",
				"created_at",
				"updated_at",
			])
			.expression((eb) =>
				eb
					.selectFrom("_emdash_redirect_write_lock")
					.select((select) => [
						select.val(id).as("id"),
						select.val(input.source).as("source"),
						select.val(input.destination).as("destination"),
						select.val(input.type ?? 301).as("type"),
						select.val(patternFlag ? 1 : 0).as("is_pattern"),
						select.val(input.enabled !== false ? 1 : 0).as("enabled"),
						select.val(0).as("hits"),
						select.val(null).as("last_hit_at"),
						select.val(input.groupName ?? null).as("group_name"),
						select.val(input.auto ? 1 : 0).as("auto"),
						select.val(ulid()).as("config_revision"),
						select.val(1).as("source_guard"),
						select.val(fence.generation).as("write_generation"),
						select.val(now).as("created_at"),
						select.val(now).as("updated_at"),
					])
					.where("id", "=", REDIRECT_WRITE_LOCK_ID)
					.where("token", "=", fence.token)
					.where("generation", "=", fence.generation),
			)
			.executeTakeFirst();
		if ((result.numInsertedOrUpdatedRows ?? 0n) === 0n) {
			throw new Error("redirect write lease expired");
		}

		return (await this.findById(id))!;
	}

	async update(
		id: string,
		input: UpdateRedirectInput,
		expectedRevision?: string,
		fence?: RedirectWriteFence,
	): Promise<Redirect | null> {
		if (!fence) {
			return this.withWriteLock((currentFence, repository) =>
				repository.update(id, input, expectedRevision, currentFence),
			);
		}
		const existing = await this.findById(id);
		if (!existing) return null;

		const now = new Date(
			Math.max(Date.now(), new Date(existing.updatedAt).getTime() + 1),
		).toISOString();
		const values: Record<string, unknown> = { updated_at: now, config_revision: ulid() };
		if (fence) values.write_generation = fence.generation;

		if (input.source !== undefined) {
			values.source = input.source;
			values.source_guard = 1;
			values.is_pattern =
				input.isPattern !== undefined ? (input.isPattern ? 1 : 0) : isPattern(input.source) ? 1 : 0;
		} else if (input.isPattern !== undefined) {
			values.is_pattern = input.isPattern ? 1 : 0;
		}

		if (input.destination !== undefined) values.destination = input.destination;
		if (input.type !== undefined) values.type = input.type;
		if (input.enabled !== undefined) values.enabled = input.enabled ? 1 : 0;
		if (input.groupName !== undefined) values.group_name = input.groupName;

		let query = this.db.updateTable("_emdash_redirects").set(values).where("id", "=", id);
		if (expectedRevision !== undefined) {
			query = query.where("config_revision", "=", expectedRevision);
		}
		if (fence) {
			query = query.where((eb) =>
				eb.exists(
					eb
						.selectFrom("_emdash_redirect_write_lock")
						.select("id")
						.where("id", "=", REDIRECT_WRITE_LOCK_ID)
						.where("token", "=", fence.token)
						.where("generation", "=", fence.generation),
				),
			);
		}
		const result = await query.executeTakeFirst();
		if (BigInt(result.numUpdatedRows) === 0n) return null;

		return (await this.findById(id))!;
	}

	async delete(
		id: string,
		expectedRevision?: string,
		fence?: RedirectWriteFence,
	): Promise<boolean> {
		if (!fence) {
			return this.withWriteLock((currentFence, repository) =>
				repository.delete(id, expectedRevision, currentFence),
			);
		}
		let query = this.db.deleteFrom("_emdash_redirects").where("id", "=", id);
		if (expectedRevision !== undefined) {
			query = query.where("config_revision", "=", expectedRevision);
		}
		if (fence) {
			query = query.where((eb) =>
				eb.exists(
					eb
						.selectFrom("_emdash_redirect_write_lock")
						.select("id")
						.where("id", "=", REDIRECT_WRITE_LOCK_ID)
						.where("token", "=", fence.token)
						.where("generation", "=", fence.generation),
				),
			);
		}
		const result = await query.executeTakeFirst();
		return BigInt(result.numDeletedRows) > 0n;
	}

	/**
	 * Fetch all enabled redirects (for loop detection graph building).
	 * Not paginated — returns the full set. Ordered oldest first: the earliest
	 * matching pattern rule wins, so this order is match precedence.
	 */
	async findAllEnabled(): Promise<Redirect[]> {
		const rows = await this.db
			.selectFrom("_emdash_redirects")
			.selectAll()
			.where("enabled", "=", 1)
			.orderBy("created_at", (order) => order.asc().nullsFirst())
			.orderBy("id", "asc")
			.execute();
		return rows.map(rowToRedirect);
	}

	// --- Matching -----------------------------------------------------------

	async findExactMatch(path: string): Promise<Redirect | null> {
		const row = await this.db
			.selectFrom("_emdash_redirects")
			.selectAll()
			.where("source", "=", path)
			.where("enabled", "=", 1)
			.where("is_pattern", "=", 0)
			.executeTakeFirst();
		return row ? rowToRedirect(row) : null;
	}

	async findEnabledPatternRules(): Promise<Redirect[]> {
		const rows = await this.db
			.selectFrom("_emdash_redirects")
			.selectAll()
			.where("enabled", "=", 1)
			.where("is_pattern", "=", 1)
			.orderBy("created_at", (order) => order.asc().nullsFirst())
			.orderBy("id", "asc")
			.execute();
		return rows.map(rowToRedirect);
	}

	/**
	 * Match a request path against all enabled redirect rules.
	 * Checks exact matches first (indexed), then pattern rules.
	 * Returns the matched redirect and the resolved destination URL.
	 */
	async matchPath(path: string): Promise<RedirectMatch | null> {
		// 1. Exact match (fast, indexed)
		let exact = await this.findExactMatch(path);
		if (!exact && path.length > 1) {
			const alt = path.endsWith("/") ? path.slice(0, -1) : `${path}/`;
			exact = await this.findExactMatch(alt);
		}
		if (exact && isSiteRelativeDestination(exact.destination)) {
			return { redirect: exact, resolvedDestination: exact.destination };
		}

		// 2. Pattern match
		const patterns = await this.findEnabledPatternRules();
		for (const redirect of patterns) {
			if (validatePattern(redirect.source)) continue;
			const compiled = compilePattern(redirect.source);
			const params = matchPattern(compiled, path);
			if (params) {
				const resolved = interpolateDestination(redirect.destination, params);
				if (isSiteRelativeDestination(resolved)) {
					return { redirect, resolvedDestination: resolved };
				}
			}
		}

		return null;
	}

	// --- Hit tracking -------------------------------------------------------

	async recordHit(id: string): Promise<void> {
		await sql`
			UPDATE _emdash_redirects
			SET hits = hits + 1, last_hit_at = ${currentTimestampValue(this.db)}, updated_at = ${currentTimestampValue(this.db)}
			WHERE id = ${id}
		`.execute(this.db);
	}

	// --- Auto-redirects (slug change) ---------------------------------------

	/**
	 * Create an auto-redirect when a content slug changes.
	 * Uses the collection's URL pattern and Astro base to compute old/new URLs.
	 * Collapses existing redirect chains pointing to the old URL and
	 * removes redirects that would shadow the now-live new URL, so a
	 * rename that is later reverted cannot form a loop (#1986).
	 *
	 * Returns the redirect now answering the old URL, which is a kept disabled
	 * or terminal rule when one sits there. Returns null when old and new URL
	 * are identical (nothing to redirect).
	 */
	async createAutoRedirect(
		collection: string,
		oldSlug: string,
		newSlug: string,
		contentId: string,
		urlPattern: string | null,
		oldPublishedAt?: string | null,
		newPublishedAt?: string | null,
	): Promise<Redirect | null> {
		const base = getBasePath();
		const withPatternSlash = (path: string) =>
			urlPattern?.endsWith("/") && !path.endsWith("/") ? `${path}/` : path;
		return this.withWriteLock(async (fence, repository) => {
			const oldUrl = `${base}${withPatternSlash(
				interpolateUrlPattern({
					pattern: urlPattern,
					collection,
					slug: oldSlug,
					id: contentId,
					date: oldPublishedAt,
				}),
			)}`;
			const newUrl = `${base}${withPatternSlash(
				interpolateUrlPattern({
					pattern: urlPattern,
					collection,
					slug: newSlug,
					id: contentId,
					date: newPublishedAt,
				}),
			)}`;

			// A redirect from a URL to itself would make the page unreachable
			if (oldUrl === newUrl) return null;

			// The new URL serves live content again — any redirect from it would
			await repository.db
				.deleteFrom("_emdash_redirects")
				.where("source", "in", redirectPathVariants(newUrl))
				.where((eb) =>
					eb.exists(
						eb
							.selectFrom("_emdash_redirect_write_lock")
							.select("id")
							.where("id", "=", REDIRECT_WRITE_LOCK_ID)
							.where("token", "=", fence.token)
							.where("generation", "=", fence.generation),
					),
				)
				.execute();

			// Collapse chains: update any existing redirects pointing to the old URL
			await repository.collapseChains(oldUrl, newUrl, fence);

			// Only active redirects are retargeted. A disabled or terminal rule at
			// the exact old URL is kept and suppresses the auto-redirect.
			const existing = await repository.db
				.selectFrom("_emdash_redirects")
				.select(["id", "source", "enabled", "type"])
				.where("source", "in", redirectPathVariants(oldUrl))
				.orderBy("id")
				.execute();
			const active = existing.filter(
				(row) => row.enabled === 1 && REDIRECT_STATUSES.some((status) => status === row.type),
			);
			let updated: Redirect | null = null;
			for (const { id } of active) {
				// oxlint-disable-next-line no-await-in-loop -- at most two rows, under the write lock
				const redirect = await repository.update(id, { destination: newUrl }, undefined, fence);
				updated ??= redirect;
			}
			if (active.length > 0) return updated;
			const kept = existing.find((row) => row.source === oldUrl);
			if (kept) return repository.findById(kept.id);

			return repository.create(
				{
					source: oldUrl,
					destination: newUrl,
					type: 301,
					isPattern: false,
					auto: true,
					groupName: "Auto: slug change",
				},
				fence,
			);
		});
	}

	/**
	 * Update all redirects whose destination matches oldDestination
	 * to point to newDestination instead. Prevents redirect chains.
	 * Returns the number of updated rows.
	 */
	async collapseChains(
		oldDestination: string,
		newDestination: string,
		fence?: RedirectWriteFence,
	): Promise<number> {
		if (!fence) {
			return this.withWriteLock((currentFence, repository) =>
				repository.collapseChains(oldDestination, newDestination, currentFence),
			);
		}
		let query = this.db
			.updateTable("_emdash_redirects")
			.set({
				destination: newDestination,
				updated_at: new Date().toISOString(),
				config_revision: ulid(),
				...(fence ? { write_generation: fence.generation } : {}),
			})
			.where("destination", "in", redirectPathVariants(oldDestination));
		if (fence) {
			query = query.where((eb) =>
				eb.exists(
					eb
						.selectFrom("_emdash_redirect_write_lock")
						.select("id")
						.where("id", "=", REDIRECT_WRITE_LOCK_ID)
						.where("token", "=", fence.token)
						.where("generation", "=", fence.generation),
				),
			);
		}
		const result = await query.executeTakeFirst();
		return Number(result.numUpdatedRows);
	}

	// --- 404 log ------------------------------------------------------------

	/**
	 * Record a 404 hit for `entry.path`.
	 *
	 * Dedups by path: repeat hits increment `hits` and refresh `last_seen_at`
	 * on the existing row instead of inserting a new one. Referrer and
	 * user-agent are truncated to bounded lengths so a malicious client can't
	 * blow up storage with huge headers. A path longer than
	 * NOT_FOUND_PATH_MAX_LENGTH is not recorded. When the table would exceed
	 * MAX_404_LOG_ROWS, the oldest entries (by `last_seen_at`) are evicted.
	 *
	 * This is called from the public redirect middleware on every 404 and
	 * must never throw for an unauthenticated caller — failures bubble up to
	 * the middleware, which catches and logs them.
	 */
	async log404(entry: {
		path: string;
		referrer?: string | null;
		userAgent?: string | null;
		ip?: string | null;
	}): Promise<void> {
		if (entry.path.length > NOT_FOUND_PATH_MAX_LENGTH) return;
		const now = new Date().toISOString();
		const referrer = truncateOrNull(entry.referrer, REFERRER_MAX_LENGTH);
		const userAgent = truncateOrNull(entry.userAgent, USER_AGENT_MAX_LENGTH);
		const ip = entry.ip ?? null;
		const id = ulid();

		// Atomic upsert by path. The UNIQUE index on `path` makes this safe
		// under concurrency: two requests for the same new path can't both
		// insert — the second one hits the conflict branch and increments
		// hits instead of failing with a uniqueness error.
		await this.db
			.insertInto("_emdash_404_log")
			.values({
				id,
				path: entry.path,
				referrer,
				user_agent: userAgent,
				ip,
				hits: 1,
				last_seen_at: now,
				created_at: now,
			})
			.onConflict((oc) =>
				oc.column("path").doUpdateSet({
					hits: sql`${sql.ref("_emdash_404_log.hits")} + 1`,
					last_seen_at: now,
					referrer,
					user_agent: userAgent,
					ip,
				}),
			)
			.execute();
	}

	/**
	 * Delete the oldest rows from `_emdash_404_log` if the row count exceeds
	 * MAX_404_LOG_ROWS. "Oldest" is by `last_seen_at`, so a path that keeps
	 * getting hit stays in the table even if it was first seen long ago.
	 *
	 * Called by scheduled system cleanup, never by the anonymous request path.
	 */
	async cleanup404Log(): Promise<number> {
		// Cheap precheck: the expensive DELETE is only needed once the table
		// has grown past MAX_404_LOG_ROWS. Counting a bounded sample avoids
		// the full-table ORDER BY/NOT IN scan on the overwhelming majority
		// of cron ticks when there is nothing to evict.
		const probe = await this.db
			.selectFrom(
				this.db
					.selectFrom("_emdash_404_log")
					.select(sql`1`.as("one"))
					.limit(MAX_404_LOG_ROWS + 1)
					.as("sample"),
			)
			.select(({ fn }) => fn.countAll<number>().as("count"))
			.executeTakeFirstOrThrow();
		if (Number(probe.count) <= MAX_404_LOG_ROWS) {
			return 0;
		}

		// Keep the newest rows in one statement. Deriving the victims inside the
		// DELETE makes overlapping cleanup runs idempotent: each statement
		// evaluates the current newest set instead of acting on a stale count.
		const result = await this.db
			.deleteFrom("_emdash_404_log")
			.where(
				"id",
				"not in",
				this.db
					.selectFrom("_emdash_404_log")
					.select("id")
					.orderBy("last_seen_at", "desc")
					.orderBy("id", "desc")
					.limit(MAX_404_LOG_ROWS),
			)
			.executeTakeFirst();
		return Number(result.numDeletedRows);
	}

	async find404s(opts: {
		cursor?: string;
		limit?: number;
		search?: string;
	}): Promise<FindManyResult<NotFoundEntry>> {
		const limit = Math.min(Math.max(opts.limit ?? 50, 1), 100);

		let query = this.db
			.selectFrom("_emdash_404_log")
			.selectAll()
			.orderBy("created_at", "desc")
			.orderBy("id", "desc")
			.limit(limit + 1);

		if (opts.search) {
			const escaped = opts.search.replace(LIKE_ESCAPE_RE, (c) => `\\${c}`);
			const term = `%${escaped}%`;
			query = query.where(sql<boolean>`path LIKE ${term} ESCAPE '\\'`);
		}

		if (opts.cursor) {
			const decoded = decodeCursor(opts.cursor);
			query = query.where((eb) =>
				eb.or([
					eb("created_at", "<", decoded.orderValue),
					eb.and([eb("created_at", "=", decoded.orderValue), eb("id", "<", decoded.id)]),
				]),
			);
		}

		const rows = await query.execute();
		const items: NotFoundEntry[] = rows.slice(0, limit).map((row) => ({
			id: row.id,
			path: row.path,
			referrer: row.referrer,
			userAgent: row.user_agent,
			ip: row.ip,
			createdAt: row.created_at,
		}));

		const result: FindManyResult<NotFoundEntry> = { items };
		if (rows.length > limit) {
			const last = items.at(-1)!;
			result.nextCursor = encodeCursor(last.createdAt, last.id);
		}

		return result;
	}

	async get404Summary(limit = 50): Promise<NotFoundSummary[]> {
		// Since rows are now deduped by path, each path has exactly one row
		// with `hits` as the running count and `last_seen_at` as the latest
		// timestamp. The subquery for `top_referrer` collapses to a simple
		// pick of the row's stored referrer (the most recent one seen).
		const rows = await sql<{
			path: string;
			count: number;
			last_seen: string;
			top_referrer: string | null;
		}>`
			SELECT
				path,
				SUM(hits) as count,
				MAX(last_seen_at) as last_seen,
				(
					SELECT referrer FROM _emdash_404_log AS inner_log
					WHERE inner_log.path = _emdash_404_log.path
						AND referrer IS NOT NULL AND referrer != ''
					LIMIT 1
				) as top_referrer
			FROM _emdash_404_log
			GROUP BY path
			ORDER BY count DESC
			LIMIT ${limit}
		`.execute(this.db);

		return rows.rows.map((row) => ({
			path: row.path,
			count: Number(row.count),
			lastSeen: row.last_seen,
			topReferrer: row.top_referrer,
		}));
	}

	async delete404(id: string): Promise<boolean> {
		const result = await this.db
			.deleteFrom("_emdash_404_log")
			.where("id", "=", id)
			.executeTakeFirst();
		return BigInt(result.numDeletedRows) > 0n;
	}

	async clear404s(): Promise<number> {
		const result = await this.db.deleteFrom("_emdash_404_log").executeTakeFirst();
		return Number(result.numDeletedRows);
	}

	async prune404s(olderThan: string): Promise<number> {
		const result = await this.db
			.deleteFrom("_emdash_404_log")
			.where("created_at", "<", olderThan)
			.executeTakeFirst();
		return Number(result.numDeletedRows);
	}
}
