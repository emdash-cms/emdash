import type {
	CommentListOptions,
	PluginCommentStatus,
	RedirectCreateInput,
	RedirectListOptions,
	RedirectUpdateInput,
	TaxonomyAccessWithWrite,
} from "../../types.js";
import type { PluginOperationArgs, PluginOperationCaller } from "./types.js";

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
export type UpdateManyItem = { id: string; data: Record<string, unknown> };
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

export function validateCollectionName(collection: string): void {
	if (!COLLECTION_NAME_RE.test(collection)) {
		throw new Error(`Invalid collection name: ${collection}`);
	}
}

export function validateStorageCollection(plugin: PluginOperationCaller, collection: string): void {
	if (!plugin.storageCollections.includes(collection)) {
		throw new Error(`Storage collection not declared: ${collection}`);
	}
}

export function requireString(args: PluginOperationArgs, key: string): string {
	const value = args[key];
	if (typeof value !== "string") throw new Error(`Missing required string parameter: ${key}`);
	return value;
}

export function optionalString(args: PluginOperationArgs, key: string): string | undefined {
	const value = args[key];
	if (value === undefined) return undefined;
	if (typeof value !== "string") throw new Error(`Parameter ${key} must be a string when provided`);
	return value;
}

export function requireCollection(args: PluginOperationArgs, key = "collection"): string {
	const collection = requireString(args, key);
	validateCollectionName(collection);
	return collection;
}

export function requireExpectedRevision(args: PluginOperationArgs): string | null {
	const value = args.expectedRevision;
	if (value === null || typeof value === "string") return value;
	throw new Error("expectedRevision must be a string or null");
}

export function requireRecord(args: PluginOperationArgs, key: string): Record<string, unknown> {
	const value = args[key];
	if (!isRecord(value)) throw new Error(`Missing required object parameter: ${key}`);
	return value;
}

export function optionalRecord(
	args: PluginOperationArgs,
	key: string,
): Record<string, unknown> | undefined {
	const value = args[key];
	if (value === undefined) return undefined;
	if (!isRecord(value)) throw new Error(`Parameter ${key} must be an object when provided`);
	return value;
}

export function requireStringArray(args: PluginOperationArgs, key: string): string[] {
	const value = args[key];
	if (!isStringArray(value)) throw new Error(`Parameter ${key} must be an array of strings`);
	return value;
}

export function requireRecordArray(
	args: PluginOperationArgs,
	key: string,
): Array<Record<string, unknown>> {
	const value = args[key];
	if (!Array.isArray(value) || !value.every(isRecord)) {
		throw new Error(`Parameter ${key} must be an array of objects`);
	}
	return value;
}

export function requireUpdateManyItems(args: PluginOperationArgs, key: string): UpdateManyItem[] {
	const value = args[key];
	if (
		!Array.isArray(value) ||
		!value.every((item) => isRecord(item) && typeof item.id === "string" && isRecord(item.data))
	) {
		throw new Error(`Parameter ${key} must be an array of { id: string, data: object } items`);
	}
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- every item was checked above
	return value as UpdateManyItem[];
}

export function requireStorageItems(args: PluginOperationArgs, key: string): StorageItem[] {
	const value = args[key];
	if (
		!Array.isArray(value) ||
		!value.every((item) => isRecord(item) && typeof item.id === "string")
	) {
		throw new Error(`Parameter ${key} must be an array of { id: string, data } items`);
	}
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- every item was checked above
	return value as StorageItem[];
}

export function requireOrderBy(
	args: PluginOperationArgs,
	key: string,
): Record<string, "asc" | "desc"> | undefined {
	const value = args[key];
	if (value === undefined) return undefined;
	if (!isRecord(value) || !Object.values(value).every((dir) => dir === "asc" || dir === "desc")) {
		throw new Error(`Parameter ${key} must be an object mapping field to "asc"|"desc"`);
	}
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- every direction was checked above
	return value as Record<string, "asc" | "desc">;
}

export function optionalLimit(args: PluginOperationArgs): number | undefined {
	const value = args.limit;
	if (value === undefined) return undefined;
	if (!Number.isInteger(value) || typeof value !== "number" || value < 1 || value > 100) {
		throw new Error("Parameter limit must be an integer between 1 and 100");
	}
	return value;
}

/** A page size clamped to 1–100, defaulting to 50 when absent or not a number. */
export function clampedLimit(value: unknown): number {
	return Math.max(1, Math.min(Number(value) || 50, 100));
}

/** @throws a `COMMENT_STATUS_INVALID` error when the argument is not a comment status. */
export function requireCommentStatus(args: PluginOperationArgs, key: string): PluginCommentStatus {
	const value = args[key];
	if (typeof value === "string" && isCommentStatus(value)) return value;
	throw codedError("COMMENT_STATUS_INVALID", `${key} must be one of: approved, pending, spam`);
}

function isCommentStatus(value: string): value is PluginCommentStatus {
	return COMMENT_STATUSES.has(value);
}

function optionalCommentStatus(
	args: PluginOperationArgs,
	key: string,
): PluginCommentStatus | undefined {
	const value = optionalString(args, key);
	if (value === undefined) return undefined;
	if (!isCommentStatus(value)) {
		throw codedError("COMMENT_STATUS_INVALID", `${key} must be one of: approved, pending, spam`);
	}
	return value;
}

export function commentListOptions(args: PluginOperationArgs): CommentListOptions {
	return {
		status: optionalCommentStatus(args, "status"),
		collection: optionalString(args, "collection"),
		contentId: optionalString(args, "contentId"),
		limit: optionalLimit(args),
		cursor: optionalString(args, "cursor"),
	};
}

export function commentCountOptions(
	args: PluginOperationArgs,
): Omit<CommentListOptions, "limit" | "cursor"> {
	return {
		status: optionalCommentStatus(args, "status"),
		collection: optionalString(args, "collection"),
		contentId: optionalString(args, "contentId"),
	};
}

function hasOptionalString(value: Record<string, unknown>, key: string): boolean {
	return value[key] === undefined || typeof value[key] === "string";
}

function hasOptionalNullableString(value: Record<string, unknown>, key: string): boolean {
	return value[key] === undefined || value[key] === null || typeof value[key] === "string";
}

function hasOptionalBoolean(value: Record<string, unknown>, key: string): boolean {
	return value[key] === undefined || typeof value[key] === "boolean";
}

function hasOptionalRedirectStatus(value: Record<string, unknown>): boolean {
	return (
		value.type === undefined ||
		(typeof value.type === "number" && REDIRECT_STATUSES.has(value.type))
	);
}

function isRedirectCreateInput(value: unknown): value is RedirectCreateInput {
	return (
		isRecord(value) &&
		typeof value.source === "string" &&
		hasOptionalString(value, "destination") &&
		hasOptionalRedirectStatus(value) &&
		hasOptionalBoolean(value, "enabled") &&
		hasOptionalNullableString(value, "groupName")
	);
}

function isRedirectUpdateInput(value: unknown): value is RedirectUpdateInput & { _rev: string } {
	return (
		isRecord(value) &&
		typeof value._rev === "string" &&
		hasOptionalString(value, "source") &&
		hasOptionalString(value, "destination") &&
		hasOptionalRedirectStatus(value) &&
		hasOptionalBoolean(value, "enabled") &&
		hasOptionalNullableString(value, "groupName")
	);
}

function isRedirectListOptions(value: unknown): value is RedirectListOptions {
	return (
		isRecord(value) &&
		(value.limit === undefined || typeof value.limit === "number") &&
		hasOptionalString(value, "cursor") &&
		hasOptionalString(value, "search") &&
		hasOptionalString(value, "group") &&
		hasOptionalBoolean(value, "enabled") &&
		hasOptionalBoolean(value, "auto")
	);
}

export function requireRedirectListOptions(args: PluginOperationArgs): RedirectListOptions {
	if (!isRedirectListOptions(args)) throw new Error("Invalid redirect list options");
	return args;
}

export function requireRedirectCreateInput(args: PluginOperationArgs): RedirectCreateInput {
	const value = args.input;
	if (!isRedirectCreateInput(value)) throw new Error("Invalid redirect create input");
	return value;
}

export function requireRedirectUpdateInput(
	args: PluginOperationArgs,
): RedirectUpdateInput & { _rev: string } {
	const value = args.input;
	if (!isRedirectUpdateInput(value)) throw new Error("Invalid redirect update input");
	return value;
}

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

export function requireEmailMessage(args: PluginOperationArgs, key: string): EmailMessage {
	const value = args[key];
	if (!isEmailMessage(value)) {
		throw new Error(
			"email/send requires message with to, subject, and text; cc must be an array of strings and replyTo a string",
		);
	}
	return value;
}

export function requireTaxonomyTermCreateInput(
	args: PluginOperationArgs,
	key: string,
): Parameters<TaxonomyAccessWithWrite["createTerm"]>[1] {
	const input = requireRecord(args, key);
	const parentId = input.parentId;
	if (parentId !== undefined && parentId !== null && typeof parentId !== "string") {
		throw new Error("Parameter input.parentId must be a string or null");
	}
	const slug = optionalString(input, "slug");
	const description = optionalString(input, "description");
	const locale = optionalString(input, "locale");
	const translationOf = optionalString(input, "translationOf");
	return {
		label: requireString(input, "label"),
		...(slug !== undefined ? { slug } : {}),
		...(parentId !== undefined ? { parentId } : {}),
		...(description !== undefined ? { description } : {}),
		...(locale !== undefined ? { locale } : {}),
		...(translationOf !== undefined ? { translationOf } : {}),
	};
}

export function requireLogLevel(args: PluginOperationArgs, key: string): LogLevel {
	const value = args[key];
	if (typeof value !== "string" || !LOG_LEVELS.has(value)) {
		throw new Error(`Parameter ${key} must be one of: debug, info, warn, error`);
	}
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- checked against LOG_LEVELS above
	return value as LogLevel;
}

/** The invocation an operation belongs to: the transport's, else the argument's. */
export function invocationIdOf(
	args: PluginOperationArgs,
	plugin: PluginOperationCaller,
): string | undefined {
	return plugin.invocationId ?? optionalString(args, "invocationId");
}
