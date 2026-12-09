import type { Kysely } from "kysely";

import { MediaUsageWorkRepository } from "../../database/repositories/media-usage-work.js";
import {
	MediaUsageRepository,
	type MediaUsageCollectionIndexStatusScope,
	type MediaUsageEntryGroup,
} from "../../database/repositories/media-usage.js";
import { MediaRepository } from "../../database/repositories/media.js";
import { InvalidCursorError } from "../../database/repositories/types.js";
import type { Database } from "../../database/types.js";
import {
	getMediaUsageActivationStatus,
	MediaUsageActivationVersionMismatchError,
} from "../../media/usage/activation.js";
import { MediaUsageCollectionDeletionRepository } from "../../media/usage/collection-deletion.js";
import {
	CONTENT_MEDIA_USAGE_ADAPTER_ID,
	CONTENT_MEDIA_USAGE_COLLECTION_SCOPE,
} from "../../media/usage/content-refresh.js";
import {
	repairContentMediaUsageAll,
	repairContentMediaUsageCollection,
	type ContentMediaUsageRepairAllResult,
	type ContentMediaUsageRepairCollectionResult,
} from "../../media/usage/content-repair.js";
import { CONTENT_SOURCE_SCHEMA_VERSION } from "../../media/usage/content-snapshots.js";
import { mediaUsageErrorDetails } from "../../media/usage/error-details.js";
import {
	runMediaUsageMaintenanceStep,
	type MediaUsageMaintenanceContinuation,
} from "../../media/usage/maintenance-engine.js";
import { invalidateContentMediaUsageSchemaChange } from "../../media/usage/schema-invalidation.js";
import {
	groupSiteSettingMediaUsage,
	MEDIA_USAGE_SITE_SETTING_OPTIONS,
	type MediaUsageSiteSetting,
} from "../../media/usage/site-settings.js";
import {
	clearMediaUsageStepFailure,
	readMediaUsageStepFailure,
	recordMediaUsageStepFailure,
} from "../../media/usage/step-failure.js";
import { ErrorCode } from "../errors.js";
import type {
	MediaUsageCoverage,
	MediaUsageCoverageStatus,
	MediaUsageDetailsResponse,
	MediaUsageEntryDetail,
	MediaUsageOccurrenceDetail,
	MediaUsageProgress,
	MediaUsageProgressAdvanceResponse,
	MediaUsageCollectionActionResponse,
	MediaUsageRepairRequest,
	MediaUsageRepairResponse,
	MediaUsageSiteSettingDetail,
	MediaUsageStatusResponse,
	MediaUsageSummary,
} from "../schemas/media-usage.js";
import type { ApiResult } from "../types.js";

export type {
	MediaUsageCoverage,
	MediaUsageCoverageStatus,
	MediaUsageDetailsResponse,
	MediaUsageEntryDetail,
	MediaUsageOccurrenceDetail,
	MediaUsageProgress,
	MediaUsageProgressAdvanceResponse,
	MediaUsageSourceDetail,
	MediaUsageRepairRequest,
	MediaUsageRepairResponse,
	MediaUsageSiteSettingDetail,
	MediaUsageSummary,
} from "../schemas/media-usage.js";

type ContentMediaUsageRepairResult =
	| ContentMediaUsageRepairCollectionResult
	| ContentMediaUsageRepairAllResult;

export async function handleMediaUsageProgress(
	db: Kysely<Database>,
): Promise<ApiResult<MediaUsageProgress>> {
	try {
		const progress = await new MediaUsageRepository(db).findCollectionProgress();
		if (!progress) {
			return {
				success: false,
				error: {
					code: ErrorCode.MEDIA_USAGE_PROGRESS_NOT_ACTIVE,
					message: "Media Usage is not active",
				},
			};
		}
		return { success: true, data: progress };
	} catch (error) {
		if (error instanceof MediaUsageActivationVersionMismatchError) {
			return {
				success: false,
				error: {
					code: ErrorCode.MEDIA_USAGE_ACTIVATION_VERSION_MISMATCH,
					message: "Media Usage activation version does not match this runtime",
				},
			};
		}
		console.error("[media-usage] progress read failed:", error);
		return {
			success: false,
			error: {
				code: ErrorCode.MEDIA_USAGE_PROGRESS_READ_ERROR,
				message: "Failed to read media usage progress",
			},
		};
	}
}

export async function handleMediaUsageProgressAdvance(
	db: Kysely<Database>,
): Promise<ApiResult<MediaUsageProgressAdvanceResponse>> {
	try {
		const step = await runMediaUsageMaintenanceStep(db);
		// Only a step that ran shows an earlier failure is resolved; keep it on the settings page.
		if (step.state === "progress" || step.state === "idle") await clearMediaUsageStepFailure(db);
		const activation = await getMediaUsageActivationStatus(db);
		// An idle step that leaves tracking off is the one that finished turning it off.
		if (activation.state === "expanded" && step.state !== "idle") {
			return {
				success: false,
				error: {
					code: ErrorCode.MEDIA_USAGE_PROGRESS_NOT_ACTIVE,
					message: "Media Usage activation has not started",
				},
			};
		}

		const progress =
			activation.state === "active"
				? await new MediaUsageRepository(db).findCollectionProgress()
				: null;
		return {
			success: true,
			data: {
				activation,
				progress,
				nextRequestInMs: continuationDelayMs(step.continuation, progress),
			},
		};
	} catch (error) {
		if (error instanceof MediaUsageActivationVersionMismatchError) {
			return {
				success: false,
				error: {
					code: ErrorCode.MEDIA_USAGE_ACTIVATION_VERSION_MISMATCH,
					message: "Media Usage activation version does not match this runtime",
				},
			};
		}
		const errorId = await recordMediaUsageStepFailure(
			db,
			ErrorCode.MEDIA_USAGE_PROGRESS_ADVANCE_ERROR,
		);
		console.error(
			`[media-usage] progress advance failed (error ${errorId}):`,
			mediaUsageErrorDetails(error),
		);
		return {
			success: false,
			error: {
				code: ErrorCode.MEDIA_USAGE_PROGRESS_ADVANCE_ERROR,
				message: "Failed to advance media usage progress",
				details: { errorId },
			},
		};
	}
}

function continuationDelayMs(
	continuation: MediaUsageMaintenanceContinuation,
	progress: MediaUsageProgress | null,
): 0 | 30_000 | null {
	if (progress?.status === "needs_attention") return null;
	if (continuation.kind === "immediate") return 0;
	if (continuation.kind === "delayed") return 30_000;
	if (progress?.status === "indexing") return 0;
	return null;
}

const DELETED_COLLECTION_LIMIT = 20;

/**
 * Each collection's indexing state and deleted collections still being cleaned up, both empty
 * unless tracking is on, and the last failed step in any state.
 */
export async function handleMediaUsageStatus(
	db: Kysely<Database>,
): Promise<ApiResult<MediaUsageStatusResponse>> {
	try {
		const activation = await getMediaUsageActivationStatus(db);
		if (activation.state !== "active") {
			return {
				success: true,
				data: {
					collections: [],
					deletedCollections: [],
					lastFailure: await readMediaUsageStepFailure(db),
				},
			};
		}
		const collections = await new MediaUsageRepository(db).findCollectionStatuses();
		const deletions = await new MediaUsageCollectionDeletionRepository(db).findRecent(
			DELETED_COLLECTION_LIMIT,
		);
		const lastFailure = await readMediaUsageStepFailure(db);
		return {
			success: true,
			data: {
				collections,
				deletedCollections: deletions.map((deletion) => ({
					collectionId: deletion.collectionId,
					slug: deletion.collectionSlug,
					state: deletion.state === "failed" ? "failed" : "cleaning",
					error:
						deletion.state === "failed" || deletion.state === "retry"
							? {
									code: deletion.lastErrorCode ?? "MEDIA_USAGE_COLLECTION_DELETION_FAILED",
									occurredAt: deletion.updatedAt,
									retryAt: deletion.state === "retry" ? deletion.nextAttemptAt : null,
								}
							: null,
				})),
				lastFailure,
			},
		};
	} catch (error) {
		if (error instanceof MediaUsageActivationVersionMismatchError) {
			return {
				success: false,
				error: {
					code: ErrorCode.MEDIA_USAGE_ACTIVATION_VERSION_MISMATCH,
					message: "Media Usage activation version does not match this runtime",
				},
			};
		}
		console.error("[media-usage] status read failed:", error);
		return {
			success: false,
			error: {
				code: ErrorCode.MEDIA_USAGE_STATUS_READ_ERROR,
				message: "Failed to read media usage status",
			},
		};
	}
}

type CollectionActionTarget =
	| { outcome: "found"; collectionId: string }
	| { outcome: "not_found" }
	| { outcome: "inactive" };

async function findCollectionActionTarget(
	db: Kysely<Database>,
	slug: string,
): Promise<CollectionActionTarget> {
	const row = await db
		.selectFrom("_emdash_collections as collection")
		.leftJoin("_emdash_media_usage_index_status as status", (join) =>
			join
				.onRef("status.collection_id", "=", "collection.id")
				.onRef("status.scope_key", "=", "collection.slug")
				.on("status.adapter_id", "=", CONTENT_MEDIA_USAGE_ADAPTER_ID)
				.on("status.scope_type", "=", CONTENT_MEDIA_USAGE_COLLECTION_SCOPE),
		)
		.select(["collection.id as collection_id", "status.capture_state as capture_state"])
		.where("collection.slug", "=", slug)
		.executeTakeFirst();
	if (!row) return { outcome: "not_found" };
	if (row.capture_state !== "active") return { outcome: "inactive" };
	return { outcome: "found", collectionId: row.collection_id };
}

function collectionActionRefusal(
	target: Exclude<CollectionActionTarget, { outcome: "found" }>,
): ApiResult<never> {
	return target.outcome === "not_found"
		? { success: false, error: { code: ErrorCode.NOT_FOUND, message: "Collection not found" } }
		: {
				success: false,
				error: {
					code: ErrorCode.MEDIA_USAGE_PROGRESS_NOT_ACTIVE,
					message: "Media Usage capture is not active for this collection",
				},
			};
}

/**
 * Queue a full re-check of every entry in a collection, as a schema change does, and clear the
 * entries that ran out of attempts so they don't keep it failed; the re-check picks them up again.
 */
export async function handleMediaUsageCollectionReindex(
	db: Kysely<Database>,
	slug: string,
): Promise<ApiResult<MediaUsageCollectionActionResponse>> {
	try {
		const refusal = await recheckCollection(db, slug);
		if (refusal) return refusal;
		return { success: true, data: { slug } };
	} catch (error) {
		console.error(`[media-usage] re-index of ${slug} failed:`, error);
		return {
			success: false,
			error: {
				code: ErrorCode.MEDIA_USAGE_COLLECTION_REINDEX_ERROR,
				message: "Failed to re-index the collection",
			},
		};
	}
}

/** Re-check a collection that needs attention, as re-indexing does, and clear the failed step. */
export async function handleMediaUsageCollectionRetry(
	db: Kysely<Database>,
	slug: string,
): Promise<ApiResult<MediaUsageCollectionActionResponse>> {
	try {
		const refusal = await recheckCollection(db, slug);
		if (refusal) return refusal;
		await clearMediaUsageStepFailure(db);
		return { success: true, data: { slug } };
	} catch (error) {
		console.error(`[media-usage] retry of ${slug} failed:`, error);
		return {
			success: false,
			error: {
				code: ErrorCode.MEDIA_USAGE_COLLECTION_RETRY_ERROR,
				message: "Failed to retry the collection",
			},
		};
	}
}

async function recheckCollection(
	db: Kysely<Database>,
	slug: string,
): Promise<ApiResult<never> | null> {
	const target = await findCollectionActionTarget(db, slug);
	if (target.outcome !== "found") return collectionActionRefusal(target);
	if (!(await invalidateContentMediaUsageSchemaChange(db, slug))) {
		return collectionActionRefusal({ outcome: "inactive" });
	}
	await new MediaUsageWorkRepository(db).deleteFailedForCollection(target.collectionId);
	return null;
}

export function aggregateMediaUsageCoverageStatus(
	scopes: readonly MediaUsageCollectionIndexStatusScope[],
): MediaUsageCoverageStatus {
	const statuses = scopes.map(normalizeMediaUsageCoverageStatus);
	if (statuses.every((status) => status === "complete")) {
		return "complete";
	}
	if (statuses.includes("unknown")) return "unknown";
	if (statuses.includes("running")) return "running";
	if (statuses.includes("stale")) return "stale";
	if (statuses.includes("partial")) return "partial";
	if (statuses.every((status) => status === "never")) return "never";
	if (statuses.every((status) => status === "failed")) return "failed";
	return "partial";
}

export async function handleMediaUsageSummaries(
	db: Kysely<Database>,
	mediaIds: readonly string[],
	options: { includeCount: boolean },
): Promise<ApiResult<Record<string, MediaUsageSummary>>> {
	if (mediaIds.length === 0) return { success: true, data: {} };

	try {
		const repository = new MediaUsageRepository(db);
		const { coverage, siteSettings } = await loadMediaUsageCoverage(repository);
		const counts =
			options.includeCount && coverage.status === "complete"
				? await repository.findActiveEntryCountsByMediaIds(mediaIds)
				: null;
		const summaries: Record<string, MediaUsageSummary> = {};

		for (const mediaId of new Set(mediaIds)) {
			summaries[mediaId] = {
				count: counts
					? (counts.get(mediaId) ?? 0) + (siteSettings.get(mediaId)?.length ?? 0)
					: null,
				coverage,
			};
		}

		return { success: true, data: summaries };
	} catch (error) {
		console.error("[media-usage] summary read failed:", error);
		return {
			success: false,
			error: {
				code: ErrorCode.MEDIA_USAGE_READ_ERROR,
				message: "Failed to read media usage",
			},
		};
	}
}

export async function handleMediaUsageDetails(
	db: Kysely<Database>,
	mediaId: string,
	options: { cursor?: string; limit?: number },
): Promise<ApiResult<MediaUsageDetailsResponse>> {
	try {
		const media = await new MediaRepository(db).findById(mediaId);
		if (!media) {
			return {
				success: false,
				error: {
					code: ErrorCode.NOT_FOUND,
					message: `Media item not found: ${mediaId}`,
				},
			};
		}

		const repository = new MediaUsageRepository(db);
		const { coverage, siteSettings } = await loadMediaUsageCoverage(repository);
		const page = await repository.findCurrentEntryUsagePageByMediaId(mediaId, options);
		return {
			success: true,
			data: {
				items: page.items.map(toMediaUsageEntryDetail),
				...(page.nextCursor ? { nextCursor: page.nextCursor } : {}),
				siteSettings: (siteSettings.get(mediaId) ?? []).map(
					(setting): MediaUsageSiteSettingDetail => ({ setting }),
				),
				coverage,
			},
		};
	} catch (error) {
		if (error instanceof InvalidCursorError) {
			return {
				success: false,
				error: { code: ErrorCode.INVALID_CURSOR, message: error.message },
			};
		}
		console.error("[media-usage] detail read failed:", error);
		return {
			success: false,
			error: {
				code: ErrorCode.MEDIA_USAGE_READ_ERROR,
				message: "Failed to read media usage",
			},
		};
	}
}

export async function handleMediaUsageRepair(
	db: Kysely<Database>,
	input: MediaUsageRepairRequest,
): Promise<ApiResult<MediaUsageRepairResponse>> {
	try {
		let result: ContentMediaUsageRepairResult;
		if (input.scope === "collection") {
			result = await repairContentMediaUsageCollection(db, { collectionSlug: input.collection });
		} else if (input.scope === "all") {
			result = await repairContentMediaUsageAll(db);
		} else {
			return {
				success: false,
				error: {
					code: ErrorCode.VALIDATION_ERROR,
					message: "Invalid media usage repair request",
				},
			};
		}

		return { success: true, data: toMediaUsageRepairResponse(result) };
	} catch (error) {
		console.error("[media-usage] repair failed:", error);
		return {
			success: false,
			error: {
				code: ErrorCode.MEDIA_USAGE_REPAIR_ERROR,
				message: "Failed to repair media usage",
			},
		};
	}
}

export function toMediaUsageRepairResponse(
	result: ContentMediaUsageRepairResult,
): MediaUsageRepairResponse {
	const collections = "collections" in result ? result.collections : [result];

	return {
		status: result.status,
		indexedSourceCount: result.indexedSourceCount,
		failedSourceCount: result.failedSourceCount,
		skippedSourceCount: result.skippedSourceCount,
		deletedSourceCount: result.deletedSourceCount,
		collections: collections.map(toMediaUsageRepairCollectionSummary),
	};
}

function toMediaUsageRepairCollectionSummary(result: ContentMediaUsageRepairCollectionResult) {
	return {
		collection: result.scope.scopeKey,
		status: result.status,
		indexedSourceCount: result.indexedSourceCount,
		failedSourceCount: result.failedSourceCount,
		skippedSourceCount: result.skippedSourceCount,
		deletedSourceCount: result.deletedSourceCount,
		lastErrorCode: result.lastErrorCode,
		startedAt: result.startedAt,
		completedAt: result.completedAt,
	};
}

function normalizeMediaUsageCoverageStatus(
	scope: MediaUsageCollectionIndexStatusScope,
): MediaUsageCoverageStatus {
	if (scope.status === null) return "never";
	if (scope.status === "complete") {
		if (scope.reconciliationRequired) return "stale";
		return scope.schemaVersion === CONTENT_SOURCE_SCHEMA_VERSION ? "complete" : "stale";
	}
	if (
		scope.status === "never" ||
		scope.status === "running" ||
		scope.status === "partial" ||
		scope.status === "failed" ||
		scope.status === "stale"
	) {
		return scope.status;
	}
	return "unknown";
}

async function loadMediaUsageCoverage(repository: MediaUsageRepository): Promise<{
	coverage: MediaUsageCoverage;
	siteSettings: Map<string, MediaUsageSiteSetting[]>;
}> {
	const { scopes, options } = await repository.findCoverageWithOptions(
		{
			adapterId: CONTENT_MEDIA_USAGE_ADAPTER_ID,
			scopeType: CONTENT_MEDIA_USAGE_COLLECTION_SCOPE,
		},
		MEDIA_USAGE_SITE_SETTING_OPTIONS,
	);
	return {
		coverage: {
			scope: "all_content_collections",
			status: aggregateMediaUsageCoverageStatus(scopes),
		},
		siteSettings: groupSiteSettingMediaUsage(options),
	};
}

function toMediaUsageEntryDetail(group: MediaUsageEntryGroup): MediaUsageEntryDetail {
	const preferred =
		group.sources.find(({ source }) => source.sourceVariant === "draft_overlay") ??
		group.sources.find(({ source }) => source.sourceVariant === "columns");
	if (!preferred) {
		throw new Error("Media usage entry has no supported source");
	}

	return {
		collection: group.collectionSlug,
		contentId: group.contentId,
		title: preferred.source.contentTitle,
		slug: preferred.source.contentSlug,
		locale: preferred.source.locale,
		status: preferred.source.contentStatus,
		scheduledAt: preferred.source.contentScheduledAt,
		deletedAt: group.contentDeletedAt,
		sources: group.sources.flatMap(({ source, occurrences }) => {
			if (source.sourceVariant !== "columns" && source.sourceVariant !== "draft_overlay") {
				return [];
			}
			return [
				{
					variant: source.sourceVariant,
					occurrences: occurrences.map((occurrence) => ({
						fieldSlug: occurrence.fieldSlug,
						fieldPath: occurrence.fieldPath,
						occurrenceIndex: occurrence.occurrenceIndex,
						referenceType: normalizeMediaUsageReferenceType(occurrence.referenceType),
					})),
				},
			];
		}),
	};
}

function normalizeMediaUsageReferenceType(
	referenceType: string,
): MediaUsageOccurrenceDetail["referenceType"] {
	if (
		referenceType === "image_field" ||
		referenceType === "file_field" ||
		referenceType === "portable_text_image" ||
		referenceType === "portable_text_video" ||
		referenceType === "link"
	) {
		return referenceType;
	}
	return "unknown";
}
