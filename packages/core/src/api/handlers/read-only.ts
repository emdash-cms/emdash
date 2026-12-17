/**
 * Read-only mode controls: status, turning the mode on and off.
 *
 * The state is the `emdash:read_only` options row (see `read-only.ts`). On
 * PostgreSQL the guard triggers see the row only once its insert commits, so
 * turning the mode on records the first unassigned transaction ID and waits
 * until every older transaction has ended.
 */

import { sql, type Kysely } from "kysely";

import { isPostgres } from "../../database/dialect-helpers.js";
import { AuditRepository } from "../../database/repositories/audit.js";
import { leaseIsLive } from "../../database/repositories/entry-locks.js";
import type { Database } from "../../database/types.js";
import { validateIdentifier } from "../../database/validate.js";
import { parseReadOnlyState, READ_ONLY_OPTION, type ReadOnlyState } from "../../read-only.js";
import { chunks, SQL_BATCH_SIZE } from "../../utils/chunks.js";
import { isMissingTableError } from "../../utils/db-errors.js";
import type { ApiResult } from "../types.js";

export interface ReadOnlyActiveEditor {
	collection: string;
	entryId: string;
	locale: string;
	title: string | null;
	userId: string;
	userName: string;
	acquiredAt: string;
}

export interface ReadOnlyStatus {
	enabled: boolean;
	message: string | null;
	enabledAt: string | null;
	enabledBy: { id: string; name: string } | null;
	/** Whether every write transaction older than the switch has ended. */
	settled: boolean;
	activeEditors: ReadOnlyActiveEditor[];
}

export interface ReadOnlyActor {
	id: string;
	ip?: string | null;
}

export interface ReadOnlySettleOptions {
	/** How long `enableReadOnly` waits for older write transactions on PostgreSQL. */
	timeoutMs?: number;
	/** First delay between settle checks, doubled up to one second. */
	intervalMs?: number;
}

/** Counted in UTF-16 code units, as a textarea's `maxLength` counts them. */
export const READ_ONLY_MESSAGE_MAX_LENGTH = 500;
export const READ_ONLY_SETTLE_TIMEOUT_MS = 30_000;

const SETTLE_INTERVAL_MS = 50;
const MAX_SETTLE_INTERVAL_MS = 1000;
const WRITE_ATTEMPTS = 5;

/** C0 and C1 control characters, which include tab and carriage return. */
const CONTROL_CHARACTER = /\p{Cc}/u;
const BIDI_FORMATTING_CHARACTER = /[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/u;
const CRLF = /\r\n/g;

type ReadOnlyErrorCode = "VALIDATION_ERROR" | "READ_ONLY_STATUS_ERROR" | "READ_ONLY_UPDATE_ERROR";

function failure(code: ReadOnlyErrorCode, message: string): ApiResult<never> {
	return { success: false, error: { code, message } };
}

/**
 * The administrator's message as stored: trimmed, CRLF folded to LF, and null
 * when empty. Returns `error` when the message is not allowed.
 */
export function normalizeReadOnlyMessage(
	message: string | null | undefined,
): { message: string | null } | { error: string } {
	if (message === null || message === undefined) return { message: null };
	const normalized = message.replace(CRLF, "\n").trim();
	if (!normalized) return { message: null };
	if (normalized.length > READ_ONLY_MESSAGE_MAX_LENGTH) {
		return { error: `Message must be at most ${READ_ONLY_MESSAGE_MAX_LENGTH} characters` };
	}
	for (const char of normalized) {
		if (char !== "\n" && CONTROL_CHARACTER.test(char)) {
			return { error: "Message must not contain control characters other than line breaks" };
		}
	}
	if (BIDI_FORMATTING_CHARACTER.test(normalized)) {
		return { error: "Message must not contain bidirectional formatting characters" };
	}
	return { message: normalized };
}

export async function getReadOnlyStatus(db: Kysely<Database>): Promise<ApiResult<ReadOnlyStatus>> {
	try {
		const stored = await readState(db);
		return { success: true, data: await buildStatus(db, stored?.state ?? null) };
	} catch (error) {
		console.error("[read-only] Failed to read read-only status:", error);
		return failure("READ_ONLY_STATUS_ERROR", "Failed to read read-only status");
	}
}

/**
 * Turn the mode on, or replace the message when it is already on. On
 * PostgreSQL, waits up to `options.timeoutMs` for write transactions that
 * started before the row became visible.
 */
export async function enableReadOnly(
	db: Kysely<Database>,
	actor: ReadOnlyActor,
	message: string | null | undefined,
	options: ReadOnlySettleOptions = {},
): Promise<ApiResult<ReadOnlyStatus>> {
	const normalized = normalizeReadOnlyMessage(message);
	if ("error" in normalized) return failure("VALIDATION_ERROR", normalized.error);

	try {
		const outcome = await writeEnabledState(db, actor.id, normalized.message);
		if (outcome.changed) {
			await recordAudit(db, actor, "site_read_only_enable", normalized.message);
		}
		let state: ReadOnlyState | null = outcome.state;
		let settled: boolean | undefined;
		if (isPostgres(db)) {
			state = await recordSettleXid(db, state);
			if (state?.settleXid) settled = await waitForSettle(db, state.settleXid, options);
		}
		return { success: true, data: await buildStatus(db, state, settled) };
	} catch (error) {
		console.error("[read-only] Failed to turn read-only mode on:", error);
		return failure("READ_ONLY_UPDATE_ERROR", "Failed to turn read-only mode on");
	}
}

/** Turn the mode off. Succeeds when it is already off. */
export async function disableReadOnly(
	db: Kysely<Database>,
	actor: ReadOnlyActor,
): Promise<ApiResult<ReadOnlyStatus>> {
	try {
		const deleted = await db
			.deleteFrom("options")
			.where("name", "=", READ_ONLY_OPTION)
			.returning("value")
			.executeTakeFirst();
		if (deleted) {
			const message = parseReadOnlyState(deleted.value)?.message ?? null;
			await recordAudit(db, actor, "site_read_only_disable", message);
		}
		return { success: true, data: await buildStatus(db, null) };
	} catch (error) {
		console.error("[read-only] Failed to turn read-only mode off:", error);
		return failure("READ_ONLY_UPDATE_ERROR", "Failed to turn read-only mode off");
	}
}

interface StoredState {
	raw: string;
	state: ReadOnlyState;
}

async function readState(db: Kysely<Database>): Promise<StoredState | null> {
	const row = await db
		.selectFrom("options")
		.select("value")
		.where("name", "=", READ_ONLY_OPTION)
		.executeTakeFirst();
	const state = parseReadOnlyState(row?.value);
	return row && state ? { raw: row.value, state } : null;
}

/**
 * Replace the stored value only while it is still `expected`, so concurrent
 * writers never drop each other's fields and a row deleted in between stays
 * deleted.
 */
async function compareAndSet(
	db: Kysely<Database>,
	expected: string,
	value: string,
): Promise<boolean> {
	const updated = await db
		.updateTable("options")
		.set({ value, revision: crypto.randomUUID() })
		.where("name", "=", READ_ONLY_OPTION)
		.where("value", "=", expected)
		.returning("name")
		.executeTakeFirst();
	return updated !== undefined;
}

function serialize(state: ReadOnlyState): string {
	const value: Record<string, string | null> = {
		message: state.message,
		enabledAt: state.enabledAt,
		enabledBy: state.enabledBy,
	};
	if (state.settleXid !== null) value.settleXid = state.settleXid;
	return JSON.stringify(value);
}

async function writeEnabledState(
	db: Kysely<Database>,
	userId: string,
	message: string | null,
): Promise<{ state: ReadOnlyState; changed: boolean }> {
	for (let attempt = 0; attempt < WRITE_ATTEMPTS; attempt++) {
		const fresh: ReadOnlyState = {
			message,
			enabledAt: new Date().toISOString(),
			enabledBy: userId,
			settleXid: null,
		};
		const inserted = await db
			.insertInto("options")
			.values({ name: READ_ONLY_OPTION, value: serialize(fresh), revision: crypto.randomUUID() })
			.onConflict((oc) => oc.column("name").doNothing())
			.returning("name")
			.executeTakeFirst();
		if (inserted) return { state: fresh, changed: true };

		const current = await readState(db);
		if (!current) continue;
		if (current.state.message === message) return { state: current.state, changed: false };
		const next = { ...current.state, message };
		if (await compareAndSet(db, current.raw, serialize(next))) {
			return { state: next, changed: true };
		}
	}
	throw new Error("The read-only state kept changing while it was written");
}

/**
 * PostgreSQL: record `settleXid`, read after the row committed, unless the
 * row already has one. Returns the stored state, or null once the mode was
 * turned off in the meantime.
 */
async function recordSettleXid(
	db: Kysely<Database>,
	state: ReadOnlyState,
): Promise<ReadOnlyState | null> {
	if (state.settleXid) return state;
	for (let attempt = 0; attempt < WRITE_ATTEMPTS; attempt++) {
		const current = await readState(db);
		if (!current) return null;
		if (current.state.settleXid) return current.state;
		const xmax = await sql<{ xid: string }>`
			SELECT txid_snapshot_xmax(txid_current_snapshot())::text AS xid
		`.execute(db);
		const settleXid = xmax.rows[0]?.xid;
		if (!settleXid) return current.state;
		const next = { ...current.state, settleXid };
		if (await compareAndSet(db, current.raw, serialize(next))) return next;
	}
	return (await readState(db))?.state ?? null;
}

/**
 * PostgreSQL: true once no transaction with an ID below `settleXid` is still
 * running, or when `settleXid` is above this server's next transaction ID,
 * as after restoring a dump from another server.
 */
async function isSettled(db: Kysely<Database>, settleXid: string): Promise<boolean> {
	const result = await sql<{ settled: boolean }>`
		SELECT txid_snapshot_xmin(txid_current_snapshot()) >= ${settleXid}::bigint
			OR ${settleXid}::bigint > txid_snapshot_xmax(txid_current_snapshot()) AS settled
	`.execute(db);
	return result.rows[0]?.settled === true;
}

async function waitForSettle(
	db: Kysely<Database>,
	settleXid: string,
	options: ReadOnlySettleOptions,
): Promise<boolean> {
	const deadline = Date.now() + (options.timeoutMs ?? READ_ONLY_SETTLE_TIMEOUT_MS);
	let interval = options.intervalMs ?? SETTLE_INTERVAL_MS;
	for (;;) {
		if (await isSettled(db, settleXid)) return true;
		const remaining = deadline - Date.now();
		if (remaining <= 0) return false;
		await new Promise((resolve) => setTimeout(resolve, Math.min(interval, remaining)));
		interval = Math.min(interval * 2, MAX_SETTLE_INTERVAL_MS);
	}
}

async function buildStatus(
	db: Kysely<Database>,
	state: ReadOnlyState | null,
	settled?: boolean,
): Promise<ReadOnlyStatus> {
	return {
		enabled: state !== null,
		message: state?.message ?? null,
		enabledAt: state?.enabledAt ?? null,
		enabledBy: state?.enabledBy ? await resolveUser(db, state.enabledBy) : null,
		settled: settled ?? (await computeSettled(db, state)),
		activeEditors: await listActiveEditors(db),
	};
}

async function computeSettled(db: Kysely<Database>, state: ReadOnlyState | null): Promise<boolean> {
	if (!state || !isPostgres(db)) return true;
	if (!state.settleXid) return false;
	return isSettled(db, state.settleXid);
}

async function resolveUser(
	db: Kysely<Database>,
	userId: string,
): Promise<{ id: string; name: string }> {
	const user = await db
		.selectFrom("users")
		.select(["name", "email"])
		.where("id", "=", userId)
		.executeTakeFirst();
	return { id: userId, name: user?.name || user?.email || userId };
}

interface LeaseRow {
	collection: string;
	entry_id: string;
	user_id: string;
	acquired_at: string;
	user_name: string | null;
	user_email: string;
	title_column: string | null;
}

interface EntrySummary {
	locale: string;
	title: string | null;
}

async function listActiveEditors(db: Kysely<Database>): Promise<ReadOnlyActiveEditor[]> {
	const leases: LeaseRow[] = await db
		.selectFrom("_emdash_entry_locks as l")
		.innerJoin("users as u", "u.id", "l.user_id")
		.innerJoin("_emdash_collections as c", "c.slug", "l.collection")
		.leftJoin("_emdash_fields as f", (join) =>
			join
				.onRef("f.collection_id", "=", "c.id")
				.on("f.slug", "=", sql<string>`COALESCE(${sql.ref("c.title_field")}, 'title')`),
		)
		.select([
			"l.collection",
			"l.entry_id",
			"l.user_id",
			"l.acquired_at",
			"u.name as user_name",
			"u.email as user_email",
			"f.slug as title_column",
		])
		.where(leaseIsLive(db, "l.expires_at"))
		.orderBy("l.acquired_at")
		.orderBy("l.collection")
		.orderBy("l.entry_id")
		.execute();
	if (leases.length === 0) return [];

	const byCollection = new Map<string, LeaseRow[]>();
	for (const lease of leases) {
		const group = byCollection.get(lease.collection);
		if (group) group.push(lease);
		else byCollection.set(lease.collection, [lease]);
	}

	const entries = new Map<string, Map<string, EntrySummary>>();
	for (const [collection, group] of byCollection) {
		entries.set(collection, await readEntries(db, collection, group));
	}

	const editors: ReadOnlyActiveEditor[] = [];
	for (const lease of leases) {
		const entry = entries.get(lease.collection)?.get(lease.entry_id);
		if (!entry) continue;
		editors.push({
			collection: lease.collection,
			entryId: lease.entry_id,
			locale: entry.locale,
			title: entry.title,
			userId: lease.user_id,
			userName: lease.user_name || lease.user_email,
			acquiredAt: lease.acquired_at,
		});
	}
	return editors;
}

/**
 * Locale and title of each leased entry that still exists, read through the
 * collection's title field. Trashed entries count as gone.
 */
async function readEntries(
	db: Kysely<Database>,
	collection: string,
	leases: LeaseRow[],
): Promise<Map<string, EntrySummary>> {
	const found = new Map<string, EntrySummary>();
	const titleColumn = leases[0]?.title_column ?? null;
	try {
		validateIdentifier(collection, "collection slug");
		if (titleColumn) validateIdentifier(titleColumn, "title field");
	} catch {
		return found;
	}
	const table = sql.table(`ec_${collection}`);
	const title = titleColumn ? sql.ref(titleColumn) : sql`NULL`;
	const ids = leases.map((lease) => lease.entry_id);
	try {
		for (const batch of chunks(ids, SQL_BATCH_SIZE)) {
			const result = await sql<{ id: string; locale: string; title: unknown }>`
				SELECT id, locale, ${title} AS title FROM ${table}
				WHERE id IN (${sql.join(batch)}) AND deleted_at IS NULL
			`.execute(db);
			for (const row of result.rows) {
				found.set(row.id, {
					locale: row.locale,
					title: typeof row.title === "string" && row.title ? row.title : null,
				});
			}
		}
	} catch (error) {
		if (isMissingTableError(error)) return found;
		throw error;
	}
	return found;
}

async function recordAudit(
	db: Kysely<Database>,
	actor: ReadOnlyActor,
	action: "site_read_only_enable" | "site_read_only_disable",
	message: string | null,
): Promise<void> {
	try {
		await new AuditRepository(db).log({
			actorId: actor.id,
			actorIp: actor.ip ?? undefined,
			action,
			resourceType: "site_setting",
			resourceId: READ_ONLY_OPTION,
			details: { message },
			status: "success",
		});
	} catch (error) {
		console.error("[read-only] Failed to write an audit log entry:", error);
	}
}
