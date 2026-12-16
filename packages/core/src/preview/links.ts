/**
 * Share links: stored, revocable `_preview` links.
 *
 * Token format: `pl_<linkId>.<base64url(contentId)>.<signature>`, where the
 * signature is HMAC-SHA256 over `preview-link:<linkId>:<contentId>` with the
 * preview secret. The database row decides whether the link still works; the
 * signature proves the token was issued by this site, so a link whose row is
 * gone can still be told apart from a made-up token.
 */

import { hasPermission, toRoleLevel } from "@emdash-cms/auth";
import type { Kysely } from "kysely";
import { decodeTime } from "ulidx";

import type { Database } from "../database/types.js";
import { decodeBase64url, encodeBase64url } from "../utils/base64.js";
import { isMissingTableError } from "../utils/db-errors.js";
import { parseContentId, verifyPreviewToken } from "./tokens.js";

export const PREVIEW_LINK_TOKEN_PREFIX = "pl_";

const HOUR = 60 * 60;
const DAY = 24 * HOUR;

/** Lifetimes the admin offers, in seconds: 1 hour, 1 day, 7, 14 and 30 days. */
export const PREVIEW_LINK_LIFETIMES = [HOUR, DAY, 7 * DAY, 14 * DAY, 30 * DAY] as const;

/** No setting or request can make a link last longer than this. */
export const PREVIEW_LINK_LIFETIME_CEILING = 30 * DAY;

export const DEFAULT_PREVIEW_LINK_LIFETIME = 7 * DAY;
export const DEFAULT_PREVIEW_LINK_MAX_LIFETIME = 30 * DAY;

/**
 * A link this young whose row can't be found is trusted on its signature: a
 * read replica may not have the row yet.
 */
const NEW_LINK_GRACE_MS = 2 * 60 * 1000;

const ULID_PATTERN = /^[0-9A-HJKMNP-TV-Z]{26}$/;
const DURATION_PATTERN = /^(\d+)([smhdw])$/;
const DURATION_UNITS: Record<string, number> = { s: 1, m: 60, h: HOUR, d: DAY, w: 7 * DAY };

/** Parses `"1h"`, `"7d"`, `"2w"` or a number of seconds. Returns null for anything else. */
export function parseLifetime(value: string | number): number | null {
	if (typeof value === "number") return Number.isInteger(value) && value > 0 ? value : null;
	const match = DURATION_PATTERN.exec(value);
	if (!match) return null;
	const seconds = Number.parseInt(match[1]!, 10) * DURATION_UNITS[match[2]!]!;
	return seconds > 0 ? seconds : null;
}

async function hmacKey(secret: string, usage: "sign" | "verify"): Promise<CryptoKey> {
	return crypto.subtle.importKey(
		"raw",
		new TextEncoder().encode(secret),
		{ name: "HMAC", hash: "SHA-256" },
		false,
		[usage],
	);
}

function signedMessage(linkId: string, contentId: string): Uint8Array<ArrayBuffer> {
	return new TextEncoder().encode(`preview-link:${linkId}:${contentId}`);
}

/** Builds the `_preview` value for a link. */
export async function createPreviewLinkToken(
	linkId: string,
	contentId: string,
	secret: string,
): Promise<string> {
	const signature = await crypto.subtle.sign(
		"HMAC",
		await hmacKey(secret, "sign"),
		signedMessage(linkId, contentId),
	);
	const encodedContentId = encodeBase64url(new TextEncoder().encode(contentId));
	return `${PREVIEW_LINK_TOKEN_PREFIX}${linkId}.${encodedContentId}.${encodeBase64url(new Uint8Array(signature))}`;
}

export function isPreviewLinkToken(token: string): boolean {
	return token.startsWith(PREVIEW_LINK_TOKEN_PREFIX);
}

/** The link id and content id of a token this site signed, or null. */
export async function readPreviewLinkToken(
	token: string,
	secret: string,
): Promise<{ linkId: string; contentId: string } | null> {
	if (!isPreviewLinkToken(token)) return null;
	const parts = token.slice(PREVIEW_LINK_TOKEN_PREFIX.length).split(".");
	if (parts.length !== 3) return null;
	const [linkId, encodedContentId, encodedSignature] = parts;
	if (!ULID_PATTERN.test(linkId)) return null;

	let contentId: string;
	let signature: Uint8Array;
	try {
		contentId = new TextDecoder("utf-8", { fatal: true }).decode(decodeBase64url(encodedContentId));
		signature = decodeBase64url(encodedSignature);
	} catch {
		return null;
	}
	if (!contentId.includes(":")) return null;

	const signatureBuffer = new ArrayBuffer(signature.byteLength);
	new Uint8Array(signatureBuffer).set(signature);
	const valid = await crypto.subtle.verify(
		"HMAC",
		await hmacKey(secret, "verify"),
		signatureBuffer,
		signedMessage(linkId, contentId),
	);
	return valid ? { linkId, contentId } : null;
}

function canReadDrafts(role: number | null): boolean {
	if (role === null) return false;
	try {
		return hasPermission({ role: toRoleLevel(role) }, "content:read_drafts");
	} catch {
		return false;
	}
}

export interface PreviewTarget {
	collection: string;
	id: string;
}

/**
 * What a `_preview` value grants.
 *
 * - `valid`: the draft of `target` may be shown. `linkId` is set for share links.
 * - `expired` / `revoked`: the link was real but no longer works.
 * - `invalid`: not a token this site issued; treat the request as if it had none.
 */
export type PreviewLinkResolution =
	| { status: "valid"; target: PreviewTarget; linkId: string | null }
	| { status: "expired" | "revoked"; target: PreviewTarget; linkId: string | null }
	| { status: "invalid" };

/**
 * Resolves a `_preview` value: a share link (one database read) or a token from
 * {@link generatePreviewToken} (no database read).
 */
export async function resolvePreviewLink(
	db: Kysely<Database>,
	token: string,
	secret: string,
	now: Date = new Date(),
): Promise<PreviewLinkResolution> {
	if (!isPreviewLinkToken(token)) {
		const legacy = await verifyPreviewToken({ token, secret });
		if (legacy.valid) {
			return { status: "valid", target: parseContentId(legacy.payload.cid), linkId: null };
		}
		if (legacy.error === "expired") {
			const cid = legacyContentId(token);
			if (cid) return { status: "expired", target: parseContentId(cid), linkId: null };
		}
		return { status: "invalid" };
	}

	const signed = await readPreviewLinkToken(token, secret);
	if (!signed) return { status: "invalid" };
	const target = parseContentId(signed.contentId);

	let row:
		| {
				collection: string;
				entry_id: string;
				expires_at: string;
				revoked_at: string | null;
				creator_id: string | null;
				creator_role: number | null;
				creator_disabled: number | null;
		  }
		| undefined;
	try {
		row = await db
			.selectFrom("_emdash_preview_links as l")
			.leftJoin("users as u", "u.id", "l.created_by")
			.select([
				"l.collection",
				"l.entry_id",
				"l.expires_at",
				"l.revoked_at",
				"u.id as creator_id",
				"u.role as creator_role",
				"u.disabled as creator_disabled",
			])
			.where("l.id", "=", signed.linkId)
			.executeTakeFirst();
	} catch (error) {
		// A failed lookup must not break the page: the visitor gets the published version.
		if (!isMissingTableError(error)) {
			console.error("[preview-links] link lookup failed:", error);
			return { status: "invalid" };
		}
	}

	if (!row) {
		const age = now.getTime() - decodeTime(signed.linkId);
		return age >= 0 && age < NEW_LINK_GRACE_MS
			? { status: "valid", target, linkId: signed.linkId }
			: { status: "expired", target, linkId: signed.linkId };
	}
	if (row.collection !== target.collection || row.entry_id !== target.id) {
		return { status: "invalid" };
	}

	const creatorCanRead =
		row.creator_id !== null && row.creator_disabled !== 1 && canReadDrafts(row.creator_role);
	if (row.revoked_at !== null || !creatorCanRead) {
		return { status: "revoked", target, linkId: signed.linkId };
	}
	if (row.expires_at <= now.toISOString()) {
		return { status: "expired", target, linkId: signed.linkId };
	}
	return { status: "valid", target, linkId: signed.linkId };
}

function legacyContentId(token: string): string | null {
	const [encodedPayload] = token.split(".");
	if (!encodedPayload) return null;
	try {
		const payload: unknown = JSON.parse(new TextDecoder().decode(decodeBase64url(encodedPayload)));
		if (payload && typeof payload === "object" && "cid" in payload) {
			const { cid } = payload;
			return typeof cid === "string" && cid.includes(":") ? cid : null;
		}
	} catch {
		return null;
	}
	return null;
}
