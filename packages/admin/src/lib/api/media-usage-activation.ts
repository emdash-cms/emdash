import { apiPath, type ApiPath } from "../../api-path.js";
import { API_BASE_PATH, apiFetch } from "./client.js";

const ACTIVATION_URL = apiPath`${API_BASE_PATH}/admin/media-usage/activation`;

export const MEDIA_USAGE_ACTIVATION_QUERY_KEY = ["media-usage-activation"] as const;
export const MEDIA_USAGE_PROGRESS_QUERY_KEY = ["media-usage-progress"] as const;
export const MEDIA_USAGE_STATUS_QUERY_KEY = ["media-usage-status"] as const;

export interface MediaUsageActivationStatus {
	state: "expanded" | "activating" | "active" | "deactivating";
	collectionCursor: string | null;
	attemptCount: number;
	drainConfirmedAt: string | null;
	lastAttemptedAt: string | null;
	lastErrorCode: "MEDIA_USAGE_ACTIVATION_FAILED" | null;
	leaseExpiresAt: string | null;
	activatedAt: string | null;
	updatedAt: string;
}

export interface MediaUsageActivationAdvanceResponse {
	outcome: "activating" | "active";
	processedCollections: number;
	activation: MediaUsageActivationStatus;
}

export interface MediaUsageProgress {
	status: "indexing" | "ready" | "needs_attention";
	readyCollections: number;
	totalCollections: number;
}

export interface MediaUsageProgressAdvanceResponse {
	activation: MediaUsageActivationStatus;
	progress: MediaUsageProgress | null;
	nextRequestInMs: 0 | 30_000 | null;
}

export type MediaUsageCollectionState = "ready" | "indexing" | "waiting" | "failed";

export interface MediaUsageCollectionError {
	/** Stable code, mapped to a localized message in the admin. */
	code: string;
	occurredAt: string;
	retryAt: string | null;
}

export interface MediaUsageCollectionStatus {
	slug: string;
	/** Entries in the collection, including trashed ones. */
	entries: number;
	/** Entries whose usage is current. */
	indexed: number;
	state: MediaUsageCollectionState;
	/** When the collection last finished indexing. */
	completedAt: string | null;
	error: MediaUsageCollectionError | null;
}

export interface MediaUsageDeletedCollectionStatus {
	collectionId: string;
	slug: string;
	state: "cleaning" | "failed";
	error: MediaUsageCollectionError | null;
}

export interface MediaUsageStepFailure {
	code: string;
	occurredAt: string;
	/** Logged with the server error, so support can find it. */
	errorId: string;
}

export interface MediaUsageStatus {
	collections: MediaUsageCollectionStatus[];
	deletedCollections: MediaUsageDeletedCollectionStatus[];
	lastFailure: MediaUsageStepFailure | null;
}

export type MediaUsageActivationErrorKind =
	| "busy"
	| "ownership_conflict"
	| "version_mismatch"
	| "denied"
	| "validation"
	| "read_failure"
	| "advance_failure"
	| "unknown";

export class MediaUsageActivationRequestError extends Error {
	constructor(
		readonly kind: MediaUsageActivationErrorKind,
		readonly status: number | null,
		/** Why the server refused, when it says. */
		readonly reason: string | null = null,
		/** Logged with the server error, so support can find it. */
		readonly errorId: string | null = null,
	) {
		super("Media usage activation request failed");
		this.name = "MediaUsageActivationRequestError";
	}
}

export async function fetchMediaUsageActivationStatus(): Promise<MediaUsageActivationStatus> {
	const response = await activationFetch(ACTIVATION_URL);
	if (!response.ok) throw await parseActivationError(response);
	const data = await readSuccessData(response);
	if (!isActivationStatus(data)) throw unknownResponse(response.status);
	return data;
}

export async function fetchMediaUsageProgress(): Promise<MediaUsageProgress> {
	const response = await activationFetch(apiPath`${API_BASE_PATH}/admin/media-usage/progress`);
	if (!response.ok) throw await parseActivationError(response);
	const data = await readSuccessData(response);
	if (!isMediaUsageProgress(data)) throw unknownResponse(response.status);
	return data;
}

export async function advanceMediaUsageProgress(): Promise<MediaUsageProgressAdvanceResponse> {
	const response = await activationFetch(apiPath`${API_BASE_PATH}/admin/media-usage/progress`, {
		method: "POST",
	});
	if (!response.ok) throw await parseActivationError(response);
	const data = await readSuccessData(response);
	if (!isProgressAdvanceResponse(data)) throw unknownResponse(response.status);
	return data;
}

/**
 * Turn tracking on. Without `writersDrained`, the server pauses saves itself and waits for saves
 * already under way before setting up.
 */
export async function advanceMediaUsageActivation(
	input: { writersDrained?: true } = {},
): Promise<MediaUsageActivationAdvanceResponse> {
	const response = await activationFetch(ACTIVATION_URL, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(input.writersDrained === true ? { writersDrained: true } : {}),
	});
	if (!response.ok) throw await parseActivationError(response);
	const data = await readSuccessData(response);
	if (!isAdvanceResponse(data)) throw unknownResponse(response.status);
	return data;
}

async function activationFetch(input: ApiPath, init?: RequestInit): Promise<Response> {
	try {
		return await apiFetch(input, init);
	} catch {
		throw unknownResponse(null);
	}
}

export async function fetchMediaUsageStatus(): Promise<MediaUsageStatus> {
	const response = await activationFetch(`${API_BASE}/admin/media-usage/status`);
	if (!response.ok) throw await parseActivationError(response);
	const data = await readSuccessData(response);
	if (!isMediaUsageStatus(data)) throw unknownResponse(response.status);
	return data;
}

/** Re-scan every entry in a collection, as after a schema change. */
export async function reindexMediaUsageCollection(slug: string): Promise<void> {
	await postCollectionAction(slug, "reindex");
}

/** Re-check a collection that needs attention and clear its failed entries. */
export async function retryMediaUsageCollection(slug: string): Promise<void> {
	await postCollectionAction(slug, "retry");
}

async function postCollectionAction(slug: string, action: "reindex" | "retry"): Promise<void> {
	const response = await activationFetch(
		`${API_BASE}/admin/media-usage/collections/${encodeURIComponent(slug)}/${action}`,
		{ method: "POST" },
	);
	if (!response.ok) throw await parseActivationError(response);
}

/** Resume cleaning up after a collection that was deleted while tracking was on. */
export async function retryMediaUsageDeletion(collectionId: string): Promise<void> {
	const response = await activationFetch(
		`${API_BASE}/admin/media-usage/collection-deletions/retry`,
		{
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ collectionId }),
		},
	);
	if (!response.ok) throw await parseActivationError(response);
}

/** Stop tracking and delete the site's usage records. */
export async function turnOffMediaUsage(): Promise<MediaUsageActivationStatus> {
	const response = await activationFetch(`${API_BASE}/admin/media-usage/deactivation`, {
		method: "POST",
	});
	if (!response.ok) throw await parseActivationError(response);
	const data = await readSuccessData(response);
	if (!isActivationStatus(data)) throw unknownResponse(response.status);
	return data;
}

async function parseActivationError(response: Response): Promise<MediaUsageActivationRequestError> {
	if (response.status === 401 || response.status === 403) {
		return new MediaUsageActivationRequestError("denied", response.status);
	}

	const body = await readJson(response);
	const error = isRecord(body) && isRecord(body.error) ? body.error : null;
	const code = error && typeof error.code === "string" ? error.code : null;
	const details = error && isRecord(error.details) ? error.details : null;
	const reason = details && typeof details.reason === "string" ? details.reason : null;
	const errorId = details && typeof details.errorId === "string" ? details.errorId : null;

	switch (code) {
		case "MEDIA_USAGE_ACTIVATION_BUSY":
		case "MEDIA_USAGE_DEACTIVATION_BUSY":
			return new MediaUsageActivationRequestError("busy", response.status, reason);
		case "MEDIA_USAGE_ACTIVATION_CONFLICT":
			return new MediaUsageActivationRequestError("ownership_conflict", response.status);
		case "MEDIA_USAGE_ACTIVATION_VERSION_MISMATCH":
			return new MediaUsageActivationRequestError("version_mismatch", response.status);
		case "UNAUTHORIZED":
		case "FORBIDDEN":
		case "INSUFFICIENT_SCOPE":
			return new MediaUsageActivationRequestError("denied", response.status);
		case "VALIDATION_ERROR":
			return new MediaUsageActivationRequestError("validation", response.status);
		case "MEDIA_USAGE_ACTIVATION_READ_ERROR":
			return new MediaUsageActivationRequestError("read_failure", response.status);
		case "MEDIA_USAGE_ACTIVATION_ADVANCE_ERROR":
		case "MEDIA_USAGE_PROGRESS_ADVANCE_ERROR":
			return new MediaUsageActivationRequestError(
				"advance_failure",
				response.status,
				null,
				errorId,
			);
		default:
			return unknownResponse(response.status);
	}
}

function unknownResponse(status: number | null): MediaUsageActivationRequestError {
	return new MediaUsageActivationRequestError("unknown", status);
}

async function readSuccessData(response: Response): Promise<unknown> {
	const body = await readJson(response);
	if (!isRecord(body) || body.success !== true || !("data" in body)) return undefined;
	return body.data;
}

async function readJson(response: Response): Promise<unknown> {
	return response.json().catch(() => undefined);
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null;
}

function isNullableString(value: unknown): value is string | null {
	return value === null || typeof value === "string";
}

function isActivationStatus(value: unknown): value is MediaUsageActivationStatus {
	if (!isRecord(value)) return false;
	return (
		(value.state === "expanded" ||
			value.state === "activating" ||
			value.state === "active" ||
			value.state === "deactivating") &&
		isNullableString(value.collectionCursor) &&
		Number.isInteger(value.attemptCount) &&
		typeof value.attemptCount === "number" &&
		value.attemptCount >= 0 &&
		isNullableString(value.drainConfirmedAt) &&
		isNullableString(value.lastAttemptedAt) &&
		(value.lastErrorCode === null || value.lastErrorCode === "MEDIA_USAGE_ACTIVATION_FAILED") &&
		isNullableString(value.leaseExpiresAt) &&
		isNullableString(value.activatedAt) &&
		typeof value.updatedAt === "string"
	);
}

function isAdvanceResponse(value: unknown): value is MediaUsageActivationAdvanceResponse {
	if (!isRecord(value) || !isActivationStatus(value.activation)) return false;
	return (
		(value.outcome === "activating" || value.outcome === "active") &&
		value.activation.state === value.outcome &&
		typeof value.processedCollections === "number" &&
		Number.isInteger(value.processedCollections) &&
		value.processedCollections >= 0 &&
		value.processedCollections <= 1
	);
}

function isMediaUsageProgress(value: unknown): value is MediaUsageProgress {
	if (
		!isRecord(value) ||
		(value.status !== "indexing" && value.status !== "ready" && value.status !== "needs_attention")
	)
		return false;
	const ready = value.readyCollections;
	const total = value.totalCollections;
	if (
		typeof ready !== "number" ||
		!Number.isSafeInteger(ready) ||
		ready < 0 ||
		typeof total !== "number" ||
		!Number.isSafeInteger(total) ||
		total < ready
	)
		return false;
	return value.status !== "ready" || ready === total;
}

function isProgressAdvanceResponse(value: unknown): value is MediaUsageProgressAdvanceResponse {
	if (!isRecord(value) || !isActivationStatus(value.activation)) return false;
	if (value.progress !== null && !isMediaUsageProgress(value.progress)) return false;
	if ((value.activation.state === "active") !== (value.progress !== null)) return false;
	return (
		value.nextRequestInMs === 0 ||
		value.nextRequestInMs === 30_000 ||
		value.nextRequestInMs === null
	);
}

const COLLECTION_STATES: ReadonlySet<unknown> = new Set<MediaUsageCollectionState>([
	"ready",
	"indexing",
	"waiting",
	"failed",
]);

function isCount(value: unknown): value is number {
	return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isCollectionError(value: unknown): value is MediaUsageCollectionError {
	return (
		isRecord(value) &&
		typeof value.code === "string" &&
		typeof value.occurredAt === "string" &&
		isNullableString(value.retryAt)
	);
}

function isCollectionStatus(value: unknown): value is MediaUsageCollectionStatus {
	return (
		isRecord(value) &&
		typeof value.slug === "string" &&
		isCount(value.entries) &&
		isCount(value.indexed) &&
		value.indexed <= value.entries &&
		COLLECTION_STATES.has(value.state) &&
		isNullableString(value.completedAt) &&
		(value.error === null || isCollectionError(value.error))
	);
}

function isMediaUsageStatus(value: unknown): value is MediaUsageStatus {
	return (
		isRecord(value) &&
		Array.isArray(value.collections) &&
		value.collections.every(isCollectionStatus)
	);
}
