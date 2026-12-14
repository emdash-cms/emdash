/**
 * Media list and upload endpoint
 *
 * GET /_emdash/api/media - List all media
 * POST /_emdash/api/media - Upload new media (via configured storage adapter)
 */

import * as path from "node:path";

import type { APIRoute } from "astro";
import { ulid } from "ulidx";

import { canReadMediaUsageCount, requirePerm } from "#api/authorize.js";
import { apiError, apiSuccess, handleError, unwrapResult } from "#api/error.js";
import { GLOBAL_UPLOAD_ALLOWLIST, resolveFieldAllowlist } from "#api/handlers/media-allowlist.js";
import { handleMediaUsageSummaries } from "#api/handlers/media-usage.js";
import { isParseError, parseQuery } from "#api/parse.js";
import { BodyTooLargeError, multipartBudget, readRequestFormData } from "#api/request-body.js";
import {
	DEFAULT_MAX_UPLOAD_SIZE,
	formatFileSize,
	mediaFolderIdSchema,
	mediaListQuery,
	mediaUploadDeduplicateForm,
	mediaUploadEnsureUniqueFilenameForm,
	mediaUploadMetadataForm,
} from "#api/schemas.js";
import { MediaRepository } from "#db/repositories/media.js";
import { enrichImageMetadata } from "#media/enrich.js";
import { matchesMimeAllowlist, resolveUploadMimeType } from "#media/mime.js";
import { computeContentHash } from "#utils/hash.js";

import type { MediaItem } from "../../types.js";

export const prerender = false;

/**
 * Add URL to media items
 * Uses relative URLs to ensure portability across deployments
 */
function addUrlToMedia(item: MediaItem): MediaItem & { url: string } {
	return {
		...item,
		url: `/_emdash/api/media/file/${item.storageKey}`,
	};
}

/**
 * List media items
 */
export const GET: APIRoute = async ({ request, locals }) => {
	const { emdash, user } = locals;

	const denied = requirePerm(user, "media:read");
	if (denied) return denied;

	if (!emdash?.handleMediaList) {
		return apiError("NOT_CONFIGURED", "EmDash is not initialized", 500);
	}

	const url = new URL(request.url);
	const query = parseQuery(url, mediaListQuery);
	if (isParseError(query)) return query;

	const result = await emdash.handleMediaList({
		cursor: query.cursor,
		page: query.page,
		limit: query.limit,
		mimeType: query.mimeType,
		q: query.q,
		folderId: query.folderId === "unfiled" ? null : query.folderId,
	});

	if (!result.success) {
		return unwrapResult(result);
	}

	// Add URL to each media item (relative URLs for portability)
	const itemsWithUrl = result.data.items.map((item) => addUrlToMedia(item));
	if (query.includeUsage !== "1") {
		return apiSuccess({
			items: itemsWithUrl,
			nextCursor: result.data.nextCursor,
			totalCount: result.data.totalCount,
		});
	}

	const includeCount = canReadMediaUsageCount(user, locals.tokenScopes);
	const usageResult = await handleMediaUsageSummaries(
		emdash.db,
		itemsWithUrl.map((item) => item.id),
		{ includeCount },
	);
	if (!usageResult.success) return unwrapResult(usageResult);

	const itemsWithUsage = [];
	for (const item of itemsWithUrl) {
		const usage = usageResult.data[item.id];
		if (!usage) return apiError("MEDIA_USAGE_READ_ERROR", "Failed to read media usage", 500);
		itemsWithUsage.push({ ...item, usage });
	}

	return apiSuccess({
		items: itemsWithUsage,
		nextCursor: result.data.nextCursor,
		totalCount: result.data.totalCount,
	});
};

/**
 * Upload media file
 *
 * Uses the configured storage adapter to store the file.
 */
export const POST: APIRoute = async ({ request, locals }) => {
	const { emdash, user } = locals;

	const denied = requirePerm(user, "media:upload");
	if (denied) return denied;

	if (!emdash?.handleMediaCreate) {
		return apiError("NOT_CONFIGURED", "EmDash is not initialized", 500);
	}

	if (!emdash?.storage) {
		return apiError("NO_STORAGE", "Storage not configured", 500);
	}

	try {
		const rawMax = emdash.config.maxUploadSize ?? DEFAULT_MAX_UPLOAD_SIZE;
		if (!Number.isFinite(rawMax) || rawMax <= 0) {
			return apiError("CONFIGURATION_ERROR", "Invalid maxUploadSize configuration", 500);
		}
		const maxUploadSize = rawMax;

		// Best-effort size check before buffering the full multipart body
		const contentLength = request.headers.get("Content-Length");
		if (contentLength && parseInt(contentLength, 10) > maxUploadSize) {
			return apiError("PAYLOAD_TOO_LARGE", "Upload too large", 413);
		}

		const formData = await readRequestFormData(request, multipartBudget(maxUploadSize));
		const fileEntry = formData.get("file");
		const file = fileEntry instanceof File ? fileEntry : null;

		if (!file) {
			return apiError("NO_FILE", "No file provided", 400);
		}

		const deduplicateResult = mediaUploadDeduplicateForm.safeParse(
			formData.get("deduplicate") ?? undefined,
		);
		if (!deduplicateResult.success) {
			return apiError("VALIDATION_ERROR", "Invalid request data", 400, {
				issues: deduplicateResult.error.issues.map((issue) => ({
					path: "deduplicate",
					message: issue.message,
				})),
			});
		}
		const ensureUniqueFilenameResult = mediaUploadEnsureUniqueFilenameForm.safeParse(
			formData.get("ensureUniqueFilename") ?? undefined,
		);
		if (!ensureUniqueFilenameResult.success) {
			return apiError("VALIDATION_ERROR", "Invalid request data", 400);
		}
		const folderEntry = formData.get("folderId");
		let folderId: string | null | undefined;
		if (folderEntry !== null) {
			if (typeof folderEntry !== "string") {
				return apiError("VALIDATION_ERROR", "Invalid request data", 400);
			}
			if (folderEntry === "unfiled") {
				folderId = null;
			} else {
				const folderResult = mediaFolderIdSchema.safeParse(folderEntry);
				if (!folderResult.success) {
					return apiError("VALIDATION_ERROR", "Invalid request data", 400);
				}
				folderId = folderResult.data;
			}
		}
		const metadataResult = mediaUploadMetadataForm.safeParse({
			alt: formData.get("alt") ?? undefined,
			caption: formData.get("caption") ?? undefined,
		});
		if (!metadataResult.success) {
			return apiError("VALIDATION_ERROR", "Invalid request data", 400, {
				issues: metadataResult.error.issues.map((issue) => ({
					path: issue.path.join("."),
					message: issue.message,
				})),
			});
		}

		// Validate file type — widen the allowlist when a field-specific list is configured
		const fieldIdEntry = formData.get("fieldId");
		const fieldId =
			typeof fieldIdEntry === "string" && fieldIdEntry.length > 0 ? fieldIdEntry : null;

		const blockTypeEntry = formData.get("blockType");
		const blockVersionEntry = formData.get("blockVersion");
		const blockType = typeof blockTypeEntry === "string" ? blockTypeEntry : undefined;
		const blockVersion =
			typeof blockVersionEntry === "string" ? Number(blockVersionEntry) : undefined;
		const fieldAllowlist = fieldId
			? await resolveFieldAllowlist(emdash.db, fieldId, blockType, blockVersion)
			: null;
		const allowlist = fieldAllowlist ?? [...GLOBAL_UPLOAD_ALLOWLIST];

		// Browsers that don't know a format (e.g. `.jxl`) may send an empty or
		// generic type; fall back to the extension map so allowed uploads aren't
		// rejected just because the client can't identify them.
		const mimeType = resolveUploadMimeType(file.name, file.type);
		if (!mimeType || !matchesMimeAllowlist(mimeType, allowlist)) {
			return apiError("INVALID_TYPE", "File type not allowed", 400);
		}

		// Check file size before buffering
		if (file.size > maxUploadSize) {
			return apiError(
				"PAYLOAD_TOO_LARGE",
				`File exceeds maximum size of ${formatFileSize(maxUploadSize)}`,
				413,
			);
		}

		// Get file content and compute hash
		const buffer = new Uint8Array(await file.arrayBuffer());
		const contentHash = await computeContentHash(buffer);

		// Check for existing media with same content hash (deduplication)
		const repo = new MediaRepository(emdash.db);
		if (deduplicateResult.data) {
			const existing = await repo.findByContentHash(contentHash);
			if (existing) {
				const itemWithUrl = addUrlToMedia(existing);
				return apiSuccess({ item: itemWithUrl, deduplicated: true });
			}
		}
		const filename = ensureUniqueFilenameResult.data
			? await repo.findAvailableFilename(file.name)
			: file.name;

		// Generate unique storage key
		const id = ulid();
		const ext = path.extname(filename) || "";
		const storageKey = `${id}${ext}`;

		// Upload to storage using the configured adapter
		await emdash.storage.upload({
			key: storageKey,
			body: buffer,
			contentType: mimeType,
		});

		// Get image dimensions from form data (sent by client)
		const widthEntry = formData.get("width");
		const widthStr = typeof widthEntry === "string" ? widthEntry : null;
		const heightEntry = formData.get("height");
		const heightStr = typeof heightEntry === "string" ? heightEntry : null;
		const width = widthStr ? parseInt(widthStr, 10) : undefined;
		const height = heightStr ? parseInt(heightStr, 10) : undefined;

		// Derive dimensions + LQIP placeholders via the shared helper.
		// If the client sent a downscaled thumbnail, decode that for the blurhash
		// (avoids OOM on large originals on memory-constrained runtimes).
		const thumbnailEntry = formData.get("thumbnail");
		const thumbnail = thumbnailEntry instanceof File ? thumbnailEntry : null;
		const placeholdersEnabled = emdash.config?.imagePlaceholders ?? true;
		const enriched = await enrichImageMetadata(buffer, mimeType, {
			knownDimensions: width != null && height != null ? { width, height } : undefined,
			placeholder:
				placeholdersEnabled && thumbnail
					? { bytes: new Uint8Array(await thumbnail.arrayBuffer()), contentType: thumbnail.type }
					: undefined,
			placeholders: placeholdersEnabled,
		});

		// Create media record
		const result = await emdash.handleMediaCreate(
			{
				filename,
				mimeType,
				size: file.size,
				alt: metadataResult.data.alt,
				caption: metadataResult.data.caption,
				// Client dimensions win over server header dimensions: the browser's
				// naturalWidth/Height apply EXIF orientation, while image-size reports
				// raw (pre-orientation) header dims — swapped for 90°/270° JPEGs.
				width: width ?? enriched.width,
				height: height ?? enriched.height,
				storageKey,
				contentHash,
				blurhash: enriched.blurhash,
				dominantColor: enriched.dominantColor,
				authorId: user?.id,
				folderId,
			},
			user ? { id: user.id, role: user.role, source: "api" } : undefined,
		);

		if (!result.success) {
			// Clean up the uploaded file on failure
			try {
				await emdash.storage.delete(storageKey);
			} catch {
				// Ignore cleanup errors
			}
			return unwrapResult(result);
		}

		// Add URL to the response (relative URL for portability)
		const itemWithUrl = addUrlToMedia(result.data.item);

		return apiSuccess({ item: itemWithUrl }, 201);
	} catch (error) {
		if (error instanceof BodyTooLargeError) {
			return apiError("PAYLOAD_TOO_LARGE", "Upload too large", 413);
		}
		return handleError(error, "Upload failed", "UPLOAD_ERROR");
	}
};
