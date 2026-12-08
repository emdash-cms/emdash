import { z } from "zod";

import type { ContentFieldFilters } from "../../../content-list-query.js";
import type { PluginCommentStatus, RedirectCreateInput, RedirectUpdateInput } from "../../types.js";
import type { PluginOperationCaller } from "./types.js";

const COLLECTION_NAME_RE = /^[a-z][a-z0-9_]*$/;
const LOG_LEVELS = new Set<string>(["debug", "info", "warn", "error"]);
const COMMENT_STATUSES = new Set<string>(["approved", "pending", "spam"]);
const REDIRECT_STATUSES = new Set([301, 302, 307, 308, 410, 451]);

export type EmailMessage = {
	to: string;
	cc?: string[];
	replyTo?: string;
	subject: string;
	text: string;
	html?: string;
};
export type LogLevel = "debug" | "info" | "warn" | "error";
export type StorageItem = { id: string; data: unknown };

export function codedError(code: string, message: string): Error & { code: string } {
	return Object.assign(new Error(message), { name: code, code });
}

export function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isStringArray(value: unknown): value is string[] {
	return Array.isArray(value) && value.every((v) => typeof v === "string");
}

export function validateStorageCollection(plugin: PluginOperationCaller, collection: string): void {
	if (!plugin.storageCollections.includes(collection)) {
		throw new Error(`Storage collection not declared: ${collection}`);
	}
}

/** The invocation an operation belongs to: the transport's, else the argument's. */
export function invocationIdOf(
	input: { invocationId?: string },
	plugin: PluginOperationCaller,
): string | undefined {
	return plugin.invocationId ?? input.invocationId;
}

/** A page size clamped to 1–100, defaulting to 50 when absent or not a number. */
export function clampedLimit(value: unknown): number {
	return Math.max(1, Math.min(Number(value) || 50, 100));
}

// ── Schema builders ──────────────────────────────────────────────────────
//
// Each builder reproduces the message the operation has always reported for
// that argument. A custom issue's `params.code` becomes the error's code, and
// `params.errorType: "TypeError"` throws a `TypeError`.

export function str(key: string) {
	return z.string({ error: `Missing required string parameter: ${key}` });
}

export function optStr(key: string) {
	return z.string({ error: `Parameter ${key} must be a string when provided` }).optional();
}

export function collectionName(key = "collection") {
	return str(key).refine((value) => COLLECTION_NAME_RE.test(value), {
		error: (issue) => `Invalid collection name: ${String(issue.input)}`,
	});
}

/** An object whose keys the operation does not decide, passed on unchanged. */
export function openRecord(key: string) {
	return z.custom<Record<string, unknown>>(isRecord, {
		error: `Missing required object parameter: ${key}`,
	});
}

/** Attribution the host owns; a plugin that supplies it in content data is ignored. */
const HOST_ATTRIBUTION_KEYS = ["author_id", "primary_byline_id"];

/**
 * A content write's field values. Other keys that are not fields of the
 * collection are refused by the save path.
 */
export function contentData() {
	return openRecord("data").transform((data) => {
		if (!HOST_ATTRIBUTION_KEYS.some((key) => Object.hasOwn(data, key))) return data;
		const fields = { ...data };
		for (const key of HOST_ATTRIBUTION_KEYS) delete fields[key];
		return fields;
	});
}

/**
 * An optional object whose keys the operation does not decide. `T` is the
 * shape the receiving access checks the object against.
 */
export function optOpenRecord<T extends Record<string, unknown> = Record<string, unknown>>(
	key: string,
) {
	return z
		.custom<T>(isRecord, {
			error: `Parameter ${key} must be an object when provided`,
		})
		.optional();
}

export function stringArray(key: string, message = `Parameter ${key} must be an array of strings`) {
	return z.custom<string[]>(isStringArray, { error: message });
}

export function expectedRevision() {
	return z.custom<string | null>((value) => value === null || typeof value === "string", {
		error: "expectedRevision must be a string or null",
	});
}

export function orderBy(key = "orderBy") {
	return z
		.custom<Record<string, "asc" | "desc">>(
			(value) =>
				isRecord(value) && Object.values(value).every((dir) => dir === "asc" || dir === "desc"),
			{ error: `Parameter ${key} must be an object mapping field to "asc"|"desc"` },
		)
		.optional();
}

/** A page size the operation refuses outside 1–100. */
export function boundedLimit() {
	return z
		.custom<number>(
			(value) => typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 100,
			{ error: "Parameter limit must be an integer between 1 and 100" },
		)
		.optional();
}

/** Any value; the operation coerces it, so no value is refused. */
export function lenient<T>(coerce: (value: unknown) => T) {
	return z.unknown().optional().transform(coerce);
}

export function anyValue() {
	return z.unknown().optional();
}

/** A value passed on unchecked, which the receiving access normalizes. */
export function unchecked<T>() {
	return z.custom<T>(() => true).optional();
}

function isCommentStatus(value: unknown): value is PluginCommentStatus {
	return typeof value === "string" && COMMENT_STATUSES.has(value);
}

export function commentStatus(key: string) {
	return z.custom<PluginCommentStatus>(isCommentStatus, {
		error: `${key} must be one of: approved, pending, spam`,
		params: { code: "COMMENT_STATUS_INVALID" },
	});
}

export function optCommentStatus(key: string) {
	return z
		.string({ error: `Parameter ${key} must be a string when provided` })
		.refine(isCommentStatus, {
			error: `${key} must be one of: approved, pending, spam`,
			params: { code: "COMMENT_STATUS_INVALID" },
		})
		.optional();
}

export function logLevel(key: string) {
	return z.custom<LogLevel>((value) => typeof value === "string" && LOG_LEVELS.has(value), {
		error: `Parameter ${key} must be one of: debug, info, warn, error`,
	});
}

export function storageItems(key: string) {
	return z.custom<StorageItem[]>(
		(value) =>
			Array.isArray(value) && value.every((item) => isRecord(item) && typeof item.id === "string"),
		{ error: `Parameter ${key} must be an array of { id: string, data } items` },
	);
}

export function bytes(message: string) {
	return z
		.custom<Uint8Array | ArrayBuffer | ArrayBufferView>(
			(value) => value instanceof ArrayBuffer || ArrayBuffer.isView(value),
			{ error: message },
		)
		.transform((value): Uint8Array => {
			if (value instanceof Uint8Array) return value;
			if (value instanceof ArrayBuffer) return new Uint8Array(value);
			return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
		});
}

/** The named keys `value` has; a key it does not have stays absent. */
function pick<T extends object, K extends keyof T>(
	value: T,
	keys: readonly K[],
): Partial<Pick<T, K>> {
	const picked: Partial<Pick<T, K>> = {};
	for (const key of keys) if (Object.hasOwn(value, key)) picked[key] = value[key];
	return picked;
}

const OPTIONAL_EMAIL_MESSAGE_KEYS = ["cc", "replyTo", "html"] as const;

function isEmailMessage(value: unknown): value is EmailMessage {
	if (!isRecord(value)) return false;
	if (typeof value.to !== "string") return false;
	if (typeof value.subject !== "string") return false;
	if (typeof value.text !== "string") return false;
	if (value.html !== undefined && typeof value.html !== "string") return false;
	if (value.cc !== undefined && !isStringArray(value.cc)) return false;
	if (value.replyTo !== undefined && typeof value.replyTo !== "string") return false;
	return true;
}

export function emailMessage() {
	return z
		.custom<EmailMessage>(isEmailMessage, {
			error:
				"email/send requires message with to, subject, and text; cc must be an array of strings and replyTo a string",
		})
		.transform(
			({ to, subject, text, ...rest }): EmailMessage => ({
				to,
				subject,
				text,
				...pick(rest, OPTIONAL_EMAIL_MESSAGE_KEYS),
			}),
		);
}

function hasOptional(value: Record<string, unknown>, key: string, type: "string" | "boolean") {
	return value[key] === undefined || typeof value[key] === type;
}

function hasOptionalNullableString(value: Record<string, unknown>, key: string): boolean {
	return value[key] === undefined || value[key] === null || typeof value[key] === "string";
}

function hasOptionalRedirectStatus(value: Record<string, unknown>): boolean {
	return (
		value.type === undefined ||
		(typeof value.type === "number" && REDIRECT_STATUSES.has(value.type))
	);
}

function hasRedirectFields(value: Record<string, unknown>): boolean {
	return (
		hasOptional(value, "destination", "string") &&
		hasOptionalRedirectStatus(value) &&
		hasOptional(value, "enabled", "boolean") &&
		hasOptionalNullableString(value, "groupName")
	);
}

// `auto` is kept so the redirect access can refuse it: EmDash manages that marker.
const OPTIONAL_REDIRECT_INPUT_KEYS = [
	"destination",
	"type",
	"enabled",
	"groupName",
	"auto",
] as const;

export function redirectCreateInput() {
	return z
		.custom<RedirectCreateInput & { auto?: unknown }>(
			(value) => isRecord(value) && typeof value.source === "string" && hasRedirectFields(value),
			{ error: "Invalid redirect create input" },
		)
		.transform(({ source, ...rest }) => ({
			source,
			...pick(rest, OPTIONAL_REDIRECT_INPUT_KEYS),
		}));
}

export function redirectUpdateInput() {
	return z
		.custom<RedirectUpdateInput & { _rev: string; auto?: unknown }>(
			(value) =>
				isRecord(value) &&
				typeof value._rev === "string" &&
				hasOptional(value, "source", "string") &&
				hasRedirectFields(value),
			{ error: "Invalid redirect update input" },
		)
		.transform(({ _rev, ...rest }) => ({
			...pick(rest, ["source", ...OPTIONAL_REDIRECT_INPUT_KEYS]),
			_rev,
		}));
}

/** An optional argument of the redirect list options, which share one message. */
export function redirectListOption<T>(check: (value: unknown) => value is T) {
	return z.custom<T | undefined>((value) => value === undefined || check(value), {
		error: "Invalid redirect list options",
	});
}

/**
 * A value parsed by an existing parser. What the parser throws becomes an
 * issue, so it is reported in the argument's declared order.
 */
export function parsedBy<T>(parse: (value: unknown) => T) {
	return z
		.unknown()
		.optional()
		.transform((value, ctx): T => {
			try {
				return parse(value);
			} catch (error) {
				ctx.addIssue({
					code: "custom",
					message: error instanceof Error ? error.message : String(error),
					params: error instanceof TypeError ? { errorType: "TypeError" } : undefined,
				});
				return z.NEVER;
			}
		});
}

function optionalStringAt(
	value: unknown,
	key: string,
	ctx: z.core.$RefinementCtx,
): string | undefined {
	if (value === undefined || typeof value === "string") return value;
	ctx.addIssue({ code: "custom", message: `Parameter ${key} must be a string when provided` });
	return undefined;
}

/**
 * `content/list` options. `where.status` and `where.locale` are checked last, so
 * an invalid one is reported only when every other argument is valid.
 */
export function contentListInput() {
	return z
		.object({
			collection: collectionName(),
			where: z
				.object(
					{
						fieldFilters: optOpenRecord<ContentFieldFilters>("where.fieldFilters"),
						status: anyValue(),
						locale: anyValue(),
					},
					{ error: "Parameter where must be an object when provided" },
				)
				.optional(),
			limit: lenient(clampedLimit),
			cursor: optStr("cursor"),
			orderBy: orderBy(),
		})
		.transform(({ where, ...input }, ctx) => {
			if (!where) return { ...input, where: undefined };
			const status = optionalStringAt(where.status, "status", ctx);
			const locale = optionalStringAt(where.locale, "locale", ctx);
			return { ...input, where: { fieldFilters: where.fieldFilters, status, locale } };
		});
}
