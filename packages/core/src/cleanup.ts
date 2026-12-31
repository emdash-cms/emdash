/**
 * System cleanup
 *
 * Runs periodic maintenance tasks that prevent unbounded accumulation of
 * expired or stale data. Called from cron scheduler ticks and (for latency-
 * sensitive subsystems) inline during relevant requests.
 *
 * Each subsystem cleanup is independent and non-fatal -- if one fails, the
 * rest still run. Failures are logged but never surface to callers.
 */

import { createKyselyAdapter } from "@emdash-cms/auth/adapters/kysely";
import type { Kysely } from "kysely";

import { ACCESS_TOKEN_TTL_SECONDS } from "./auth/api-tokens.js";
import { cleanupExpiredChallenges } from "./auth/challenge-store.js";
import { MediaRepository } from "./database/repositories/media.js";
import { RedirectRepository } from "./database/repositories/redirect.js";
import { RevisionRepository } from "./database/repositories/revision.js";
import type { Database } from "./database/types.js";
import { isCacheableMediaKey, mediaCacheTag } from "./media/image-endpoint.js";
import { removeUploadAttempt } from "./media/upload-attempts.js";
import { cleanupMediaUsage } from "./media/usage/cleanup.js";
import type { Storage } from "./storage/types.js";
import { chunks } from "./utils/chunks.js";

/** Most tags Cloudflare accepts in one purge call. */
const PURGE_TAG_BATCH = 100;

/**
 * Result of a system cleanup run.
 * Each field is the number of rows deleted, or -1 if the cleanup failed.
 */
export interface CleanupResult {
	challenges: number;
	expiredTokens: number;
	oauthTokens: number;
	authorizationCodes: number;
	deviceCodes: number;
	/**
	 * Atmosphere sign-in rows: OAuth states of sign-ins that were never
	 * finished, and token sets stored by earlier versions of the provider.
	 */
	atprotoStorage: number;
	pendingUploads: number;
	pendingUploadFiles: number;
	uploadAttempts: number;
	revisionsPruned: number;
	mediaUsage: number;
	/** Oldest 404-log rows deleted to restore the hard cap. */
	notFoundLog: number;
	/** Transfer operations whose staging area was collected. */
	transferStaging: number;
}

const REVISION_KEEP_COUNT = 50;
const REVISION_PRUNE_BATCH_SIZE = 10;

/**
 * Revoking a refresh token finds the access tokens issued from it through its
 * row, and those can outlive it by one access token lifetime. A device code's
 * row is what lets a client that is still polling get `expired_token`.
 */
const OAUTH_EXPIRY_GRACE_MS = ACCESS_TOKEN_TTL_SECONDS * 1000;

/**
 * `@emdash-cms/auth-atproto` stores the OAuth state of each sign-in it starts
 * in `_plugin_storage`. A state is valid for 10 minutes and is otherwise only
 * deleted by the callback that presents it. Earlier versions of the provider
 * also stored a `sessions` row per account that nothing reads.
 */
const ATPROTO_STORAGE_NAMESPACE = "auth:atproto";
const ATPROTO_STATE_MAX_AGE_MS = 60 * 60 * 1000;

/** Target cadence for full system cleanup. */
export const SYSTEM_CLEANUP_INTERVAL_MS = 60 * 60 * 1000;

/**
 * Tolerance when comparing the last cleanup time to the interval. Allows
 * a tick that fires slightly before the exact hour to still be treated as
 * the hourly cleanup when the previous one ran at the start of the hour.
 */
const SYSTEM_CLEANUP_INTERVAL_TOLERANCE_MS = 5 * 60 * 1000;

/**
 * Decide whether the full system cleanup should run for this tick.
 *
 * Bookkeeping cleanup is expensive on serverless free tiers with tight CPU
 * budgets, so it runs once per hour on the top of the hour. The per-minute
 * path keeps only scheduled publishing, cron tasks, and the heartbeat.
 */
export function shouldRunSystemCleanup(currentTime: Date, lastRunAt?: Date | null): boolean {
	if (currentTime.getUTCMinutes() !== 0) return false;
	if (!lastRunAt) return true;
	return (
		currentTime.getTime() - lastRunAt.getTime() >=
		SYSTEM_CLEANUP_INTERVAL_MS - SYSTEM_CLEANUP_INTERVAL_TOLERANCE_MS
	);
}

/**
 * Run all system cleanup tasks.
 *
 * Safe to call frequently -- each subsystem tolerates repeated calls, and
 * repeated calls with nothing to clean are cheap.
 *
 * @param db - The database instance
 * @param storage - Optional storage backend for deleting orphaned files.
 *   When omitted, pending upload DB rows are still deleted but the
 *   corresponding files in object storage are not removed.
 * @param invalidateRouteCache - Purges route cache tags; called with the media
 *   tags of the stored files this run removed.
 * @param options.readOnly - The site is read-only: skip removing abandoned
 *   pending media and pruning revisions, the steps that write guarded tables.
 *   They report 0.
 */
export async function runSystemCleanup(
	db: Kysely<Database>,
	storage?: Storage,
	invalidateRouteCache?: (tags: string[]) => Promise<void>,
	options: { readOnly?: boolean } = {},
): Promise<CleanupResult> {
	const readOnly = options.readOnly === true;
	const removedKeys: string[] = [];
	const result: CleanupResult = {
		challenges: -1,
		expiredTokens: -1,
		oauthTokens: -1,
		authorizationCodes: -1,
		deviceCodes: -1,
		atprotoStorage: -1,
		pendingUploads: -1,
		pendingUploadFiles: -1,
		uploadAttempts: -1,
		revisionsPruned: -1,
		mediaUsage: -1,
		notFoundLog: -1,
		transferStaging: -1,
	};

	// 1. Passkey challenges (expire after 60s, clean anything past 5 min)
	try {
		result.challenges = await cleanupExpiredChallenges(db);
	} catch (error) {
		console.error("[cleanup] Failed to clean expired challenges:", error);
	}

	// 2. Magic link / invite / signup tokens
	try {
		const authAdapter = createKyselyAdapter(db);
		await authAdapter.deleteExpiredTokens();
		result.expiredTokens = 0; // deleteExpiredTokens returns void
	} catch (error) {
		console.error("[cleanup] Failed to clean expired tokens:", error);
	}

	// 3. Pending media uploads (abandoned after 1 hour)
	//    Delete DB rows first, then remove corresponding files from storage.
	if (readOnly) {
		result.pendingUploads = 0;
		result.pendingUploadFiles = 0;
	} else {
		try {
			const mediaRepo = new MediaRepository(db);
			const orphanedKeys = await mediaRepo.cleanupPendingUploads();
			result.pendingUploads = orphanedKeys.length;

			// Delete orphaned files from object storage
			if (storage && orphanedKeys.length > 0) {
				let filesDeleted = 0;
				for (const key of orphanedKeys) {
					try {
						await storage.delete(key);
						filesDeleted++;
						removedKeys.push(key);
					} catch (error) {
						// Log per-file failures but continue -- storage.delete is
						// documented as idempotent, so this is an unexpected error.
						console.error(`[cleanup] Failed to delete storage file ${key}:`, error);
					}
				}
				result.pendingUploadFiles = filesDeleted;
			} else {
				result.pendingUploadFiles = 0;
			}
		} catch (error) {
			console.error("[cleanup] Failed to clean pending uploads:", error);
		}
	}

	// 4. Uploaded objects that lost publication races or outlived their media row
	try {
		const mediaRepo = new MediaRepository(db);
		const completedAttemptsDeleted = await mediaRepo.deleteCompletedUploadAttempts();
		if (!storage) {
			result.uploadAttempts = completedAttemptsDeleted;
		} else {
			const storageKeys = await mediaRepo.findUploadAttemptsForCleanup();
			let attemptsDeleted = completedAttemptsDeleted;
			for (const storageKey of storageKeys) {
				if (await removeUploadAttempt(storage, mediaRepo, storageKey)) {
					attemptsDeleted++;
					removedKeys.push(storageKey);
				}
			}
			result.uploadAttempts = attemptsDeleted;
		}
	} catch (error) {
		console.error("[cleanup] Failed to clean media upload attempts:", error);
	}

	if (invalidateRouteCache) {
		const tags = removedKeys.filter(isCacheableMediaKey).map(mediaCacheTag);
		for (const batch of chunks(tags, PURGE_TAG_BATCH)) {
			try {
				await invalidateRouteCache(batch);
			} catch (error) {
				console.error("[cleanup] Failed to purge removed media from the route cache:", error);
			}
		}
	}

	try {
		const stateCutoff = new Date(Date.now() - ATPROTO_STATE_MAX_AGE_MS).toISOString();
		const deleted = await db
			.deleteFrom("_plugin_storage")
			.where("plugin_id", "=", ATPROTO_STORAGE_NAMESPACE)
			.where((eb) =>
				eb.or([
					eb("collection", "=", "sessions"),
					eb.and([eb("collection", "=", "states"), eb("created_at", "<", stateCutoff)]),
				]),
			)
			.executeTakeFirst();
		result.atprotoStorage = Number(deleted.numDeletedRows);
	} catch (error) {
		console.error("[cleanup] Failed to clean Atmosphere sign-in storage:", error);
	}

	const oauthCutoff = new Date(Date.now() - OAUTH_EXPIRY_GRACE_MS).toISOString();

	try {
		const deleted = await db
			.deleteFrom("_emdash_oauth_tokens")
			.where("expires_at", "<", oauthCutoff)
			.executeTakeFirst();
		result.oauthTokens = Number(deleted.numDeletedRows);
	} catch (error) {
		console.error("[cleanup] Failed to clean expired OAuth tokens:", error);
	}

	try {
		const { cleanupExpiredAuthorizationCodes } =
			await import("./api/handlers/oauth-authorization.js");
		result.authorizationCodes = await cleanupExpiredAuthorizationCodes(db);
	} catch (error) {
		console.error("[cleanup] Failed to clean expired authorization codes:", error);
	}

	try {
		const deleted = await db
			.deleteFrom("_emdash_device_codes")
			.where("expires_at", "<", oauthCutoff)
			.executeTakeFirst();
		result.deviceCodes = Number(deleted.numDeletedRows);
	} catch (error) {
		console.error("[cleanup] Failed to clean expired device codes:", error);
	}

	if (readOnly) {
		result.revisionsPruned = 0;
	} else {
		try {
			result.revisionsPruned = await pruneQueuedRevisions(db);
		} catch (error) {
			console.error("[cleanup] Failed to prune revisions:", error);
		}
	}

	try {
		const mediaUsage = await cleanupMediaUsage(db);
		result.mediaUsage = mediaUsage.status === "failed" ? -1 : mediaUsage.deletedRows;
	} catch (error) {
		console.error("[cleanup] Failed to clean media usage:", error);
	}

	try {
		result.notFoundLog = await new RedirectRepository(db).cleanup404Log();
	} catch (error) {
		console.error("[cleanup] Failed to cap the 404 log:", error);
	}

	if (storage) {
		try {
			const { collectTransferStaging } = await import("./transfer/gc.js");
			result.transferStaging = (await collectTransferStaging(db, storage)).collected;
		} catch (error) {
			console.error("[transfer] Failed to collect transfer staging:", error);
		}
	} else {
		result.transferStaging = 0;
	}

	return result;
}

async function pruneQueuedRevisions(db: Kysely<Database>): Promise<number> {
	const queued = await db
		.selectFrom("_emdash_revision_prune_queue")
		.selectAll()
		.orderBy("revision_id")
		.limit(REVISION_PRUNE_BATCH_SIZE)
		.execute();
	const revisionRepo = new RevisionRepository(db);
	let totalPruned = 0;

	for (const row of queued) {
		try {
			totalPruned += await revisionRepo.pruneQueuedEntry(
				row.collection,
				row.entry_id,
				row.revision_id,
				REVISION_KEEP_COUNT,
			);
		} catch (error) {
			console.error(
				`[cleanup] Failed to prune revisions for ${row.collection}/${row.entry_id}:`,
				error,
			);
		}
	}

	return totalPruned;
}
