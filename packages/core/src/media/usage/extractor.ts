import { Parser } from "htmlparser2";

import { isPortableTextVideoBlock } from "../../content/converters/video.js";
import { normalizeMime } from "../mime.js";
import { INTERNAL_MEDIA_PREFIX } from "../normalize.js";
import { isAbsoluteLocalMediaFileUrlCandidate, storageKeyFromLocalMediaFileUrl } from "../url.js";
import type {
	ExtractedMediaUsageOccurrence,
	ExtractMediaUsageOccurrencesInput,
	MediaKind,
	MediaUsageExtractionSubField,
	MediaUsageReferenceType,
} from "./types.js";

const URL_LIKE_RE = /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i;

interface ExtractionContext {
	seen: Set<string>;
	siteOrigin?: string;
	onAbsoluteLocalMediaUrlCandidate?: () => void;
}

interface MediaRef {
	mediaId: string | null;
	provider: string;
	providerAssetId: string;
	mediaKind: MediaKind | null;
	mimeType: string | null;
	storageKey?: string;
}

interface AddOccurrenceInput {
	fieldSlug: string;
	fieldPath: string;
	referenceType: MediaUsageReferenceType;
	value: unknown;
	fallbackKind: MediaKind | null;
}

export function extractMediaUsageOccurrences({
	fields,
	data,
	siteOrigin,
	onAbsoluteLocalMediaUrlCandidate,
}: ExtractMediaUsageOccurrencesInput): ExtractedMediaUsageOccurrence[] {
	const occurrences: ExtractedMediaUsageOccurrence[] = [];
	const context: ExtractionContext = {
		seen: new Set<string>(),
		siteOrigin,
		onAbsoluteLocalMediaUrlCandidate,
	};

	for (const field of fields) {
		const value = data[field.slug];

		if (field.type === "string" || field.type === "url") {
			addLinkOccurrence(occurrences, context, field.slug, field.slug, value);
			continue;
		}

		if (field.type === "image") {
			addImageOccurrences(occurrences, context, field.slug, field.slug, value);
			continue;
		}

		if (field.type === "file") {
			addOccurrence(occurrences, context, {
				fieldSlug: field.slug,
				fieldPath: field.slug,
				referenceType: "file_field",
				value,
				fallbackKind: null,
			});
			continue;
		}

		if (field.type === "repeater") {
			extractRepeaterOccurrences(
				occurrences,
				context,
				field.slug,
				value,
				field.validation?.subFields,
			);
			continue;
		}

		if (field.type === "portableText") {
			extractPortableTextOccurrences(occurrences, context, field.slug, value);
			continue;
		}

		if (field.type === "blocks") {
			extractBlockOccurrences(occurrences, context, field, value);
		}
	}

	return occurrences;
}

function extractRepeaterOccurrences(
	occurrences: ExtractedMediaUsageOccurrence[],
	context: ExtractionContext,
	fieldSlug: string,
	value: unknown,
	subFields: readonly MediaUsageExtractionSubField[] | undefined,
	pathPrefix = fieldSlug,
): void {
	if (!Array.isArray(value) || !Array.isArray(subFields)) return;

	for (const [itemIndex, item] of value.entries()) {
		if (!isRecord(item)) continue;

		for (const subField of subFields) {
			if (subField.type === "string" || subField.type === "url") {
				addLinkOccurrence(
					occurrences,
					context,
					fieldSlug,
					`${pathPrefix}[${itemIndex}].${subField.slug}`,
					item[subField.slug],
				);
				continue;
			}
			if (subField.type !== "image") continue;

			addImageOccurrences(
				occurrences,
				context,
				fieldSlug,
				`${pathPrefix}[${itemIndex}].${subField.slug}`,
				item[subField.slug],
			);
		}
	}
}

function addImageOccurrences(
	occurrences: ExtractedMediaUsageOccurrence[],
	context: ExtractionContext,
	fieldSlug: string,
	fieldPath: string,
	value: unknown,
): void {
	addOccurrence(occurrences, context, {
		fieldSlug,
		fieldPath,
		referenceType: "image_field",
		value,
		fallbackKind: "image",
	});
	if (isRecord(value) && value.darkVariant != null) {
		addOccurrence(occurrences, context, {
			fieldSlug,
			fieldPath: `${fieldPath}.darkVariant`,
			referenceType: "image_field",
			value: value.darkVariant,
			fallbackKind: "image",
		});
	}
}

function extractPortableTextOccurrences(
	occurrences: ExtractedMediaUsageOccurrence[],
	context: ExtractionContext,
	fieldSlug: string,
	value: unknown,
	pathPrefix = fieldSlug,
): void {
	if (!Array.isArray(value)) return;

	for (const [blockIndex, block] of value.entries()) {
		if (!isRecord(block)) continue;

		if (block._type === "block" && Array.isArray(block.markDefs)) {
			for (const [markIndex, mark] of block.markDefs.entries()) {
				if (!isRecord(mark)) continue;
				addLinkOccurrence(
					occurrences,
					context,
					fieldSlug,
					`${pathPrefix}[${blockIndex}].markDefs[${markIndex}].href`,
					mark.href,
				);
			}
		}

		if (block._type === "htmlBlock" && typeof block.html === "string") {
			const keys = new Set<string>();
			new Parser({
				onopentag(_name, attribs) {
					for (const name of ["href", "src"]) {
						const url = attribs[name];
						const key =
							typeof url === "string" ? extractLocalMediaFileStorageKey(url, context) : null;
						if (key && !keys.has(key)) {
							addLinkOccurrence(
								occurrences,
								context,
								fieldSlug,
								`${pathPrefix}[${blockIndex}].html`,
								url,
								keys.size,
							);
							keys.add(key);
						}
					}
				},
			}).end(block.html);
		}

		if (block._type === "image") {
			addPortableTextAssetOccurrence(
				occurrences,
				context,
				fieldSlug,
				`${pathPrefix}[${blockIndex}]`,
				block.asset,
				"image",
			);
			if (isRecord(block.darkVariant)) {
				addPortableTextAssetOccurrence(
					occurrences,
					context,
					fieldSlug,
					`${pathPrefix}[${blockIndex}].darkVariant`,
					block.darkVariant.asset,
					"image",
				);
			}
			continue;
		}

		// A plugin's own `video` block may hold a reference that isn't media.
		if (isPortableTextVideoBlock(block)) {
			addPortableTextAssetOccurrence(
				occurrences,
				context,
				fieldSlug,
				`${pathPrefix}[${blockIndex}]`,
				block.asset,
				"video",
			);
			continue;
		}

		// A gallery block holds its images in `images[]`, each with its own asset.
		if (block._type === "gallery" && Array.isArray(block.images)) {
			for (const [imageIndex, image] of block.images.entries()) {
				if (!isRecord(image)) continue;
				addPortableTextAssetOccurrence(
					occurrences,
					context,
					fieldSlug,
					`${pathPrefix}[${blockIndex}].images[${imageIndex}]`,
					image.asset,
					"image",
				);
			}
		}
	}
}

export class MediaUsageBlockResolutionError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "MediaUsageBlockResolutionError";
	}
}

function extractBlockOccurrences(
	occurrences: ExtractedMediaUsageOccurrence[],
	context: ExtractionContext,
	field: ExtractMediaUsageOccurrencesInput["fields"][number],
	value: unknown,
): void {
	if (!Array.isArray(value)) return;
	const types = new Map((field.blockTypes ?? []).map((type) => [type.slug, type]));
	for (const [index, block] of value.entries()) {
		if (!isRecord(block)) continue;
		if (
			typeof block._type !== "string" ||
			typeof block._version !== "number" ||
			typeof block._key !== "string" ||
			block._key.length === 0
		) {
			throw new MediaUsageBlockResolutionError(
				`Block at ${field.slug}[${index}] has invalid identity metadata`,
			);
		}
		const type = types.get(block._type);
		const version = type?.versions.find((candidate) => candidate.version === block._version);
		if (!type || !version || version.unsupportedTypes?.length) {
			throw new MediaUsageBlockResolutionError(
				`Block at ${field.slug}[${index}] has no retained definition`,
			);
		}
		const pathPrefix = `${field.slug}.${block._key}`;
		for (const nestedField of version.fields) {
			const nestedValue = block[nestedField.slug];
			const nestedPath = `${pathPrefix}.${nestedField.slug}`;
			if (nestedField.type === "string" || nestedField.type === "url") {
				addLinkOccurrence(occurrences, context, field.slug, nestedPath, nestedValue);
			} else if (nestedField.type === "image") {
				addImageOccurrences(occurrences, context, field.slug, nestedPath, nestedValue);
			} else if (nestedField.type === "file") {
				addOccurrence(occurrences, context, {
					fieldSlug: field.slug,
					fieldPath: nestedPath,
					referenceType: "file_field",
					value: nestedValue,
					fallbackKind: null,
				});
			} else if (nestedField.type === "portableText") {
				extractPortableTextOccurrences(occurrences, context, field.slug, nestedValue, nestedPath);
			} else if (nestedField.type === "repeater") {
				extractRepeaterOccurrences(
					occurrences,
					context,
					field.slug,
					nestedValue,
					nestedField.validation?.subFields,
					nestedPath,
				);
			}
		}
	}
}

function addPortableTextAssetOccurrence(
	occurrences: ExtractedMediaUsageOccurrence[],
	context: ExtractionContext,
	fieldSlug: string,
	pathPrefix: string,
	asset: unknown,
	kind: "image" | "video",
): void {
	if (!isRecord(asset)) return;

	const provider = normalizeProvider(asset.provider);
	const fieldPath = (key: string) => `${pathPrefix}.asset.${key}`;
	const referenceType = kind === "video" ? "portable_text_video" : "portable_text_image";
	const mimeType = normalizeMimeValue(asset.mimeType);
	const ref = readPortableTextAssetRef(asset, provider);
	if (ref) {
		addRefOccurrence(occurrences, context, {
			fieldSlug,
			fieldPath: fieldPath(ref.key),
			referenceType,
			ref: buildMediaRef({ id: ref.id, provider, mimeType, fallbackKind: kind }),
		});
		return;
	}

	if (provider !== "local") return;
	const fileUrl = readPortableTextAssetFileUrl(asset, context);
	if (!fileUrl) return;
	addRefOccurrence(occurrences, context, {
		fieldSlug,
		fieldPath: fieldPath(fileUrl.key),
		referenceType,
		ref: {
			mediaId: null,
			provider,
			providerAssetId: fileUrl.storageKey,
			mediaKind: mediaKindFromMime(mimeType) ?? kind,
			mimeType,
			storageKey: fileUrl.storageKey,
		},
	});
}

function addLinkOccurrence(
	occurrences: ExtractedMediaUsageOccurrence[],
	context: ExtractionContext,
	fieldSlug: string,
	fieldPath: string,
	value: unknown,
	occurrenceIndex = 0,
): void {
	const storageKey =
		typeof value === "string" ? extractLocalMediaFileStorageKey(value, context) : null;
	if (!storageKey) return;
	addRefOccurrence(occurrences, context, {
		fieldSlug,
		fieldPath,
		occurrenceIndex,
		referenceType: "link",
		ref: {
			mediaId: null,
			provider: "local",
			providerAssetId: storageKey,
			storageKey,
			mediaKind: null,
			mimeType: null,
		},
	});
}

function addOccurrence(
	occurrences: ExtractedMediaUsageOccurrence[],
	context: ExtractionContext,
	input: AddOccurrenceInput,
): void {
	const ref = readMediaRef(input.value, input.fallbackKind);
	if (!ref) return;

	addRefOccurrence(occurrences, context, {
		fieldSlug: input.fieldSlug,
		fieldPath: input.fieldPath,
		referenceType: input.referenceType,
		ref,
	});
}

function addRefOccurrence(
	occurrences: ExtractedMediaUsageOccurrence[],
	context: ExtractionContext,
	input: {
		fieldSlug: string;
		fieldPath: string;
		referenceType: MediaUsageReferenceType;
		occurrenceIndex?: number;
		ref: MediaRef | null;
	},
): void {
	if (!input.ref) return;

	const occurrence: ExtractedMediaUsageOccurrence = {
		fieldSlug: input.fieldSlug,
		fieldPath: input.fieldPath,
		occurrenceIndex: input.occurrenceIndex ?? 0,
		referenceType: input.referenceType,
		mediaId: input.ref.mediaId,
		provider: input.ref.provider,
		providerAssetId: input.ref.providerAssetId,
		mediaKind: input.ref.mediaKind,
		mimeType: input.ref.mimeType,
		...(input.ref.storageKey === undefined ? {} : { storageKey: input.ref.storageKey }),
	};

	const key = [
		occurrence.fieldSlug,
		occurrence.fieldPath,
		occurrence.occurrenceIndex,
		occurrence.referenceType,
		occurrence.provider,
		occurrence.providerAssetId,
		occurrence.mediaId ?? "",
	].join("\0");

	if (context.seen.has(key)) return;
	context.seen.add(key);
	occurrences.push(occurrence);
}

function readMediaRef(value: unknown, fallbackKind: MediaKind | null): MediaRef | null {
	if (typeof value === "string") {
		const id = normalizeLocalMediaId(value);
		return id ? buildMediaRef({ id, provider: "local", mimeType: null, fallbackKind }) : null;
	}

	if (!isRecord(value)) return null;

	const provider = normalizeProvider(value.provider);
	const id = provider === "local" ? normalizeLocalMediaId(value.id) : normalizeStableId(value.id);
	if (!id) return null;

	return buildMediaRef({
		id,
		provider,
		mimeType: normalizeMimeValue(value.mimeType),
		fallbackKind,
	});
}

function buildMediaRef(input: {
	id: string;
	provider: string;
	mimeType: string | null;
	fallbackKind: MediaKind | null;
}): MediaRef | null {
	const provider = normalizeProvider(input.provider);
	if (provider === "external") return null;

	return {
		mediaId: provider === "local" ? input.id : null,
		provider,
		providerAssetId: input.id,
		mediaKind: mediaKindFromMime(input.mimeType) ?? input.fallbackKind,
		mimeType: input.mimeType,
	};
}

function readPortableTextAssetRef(
	asset: Record<string, unknown>,
	provider: string,
): { key: "_ref" | "id"; id: string } | null {
	const normalizeId = provider === "local" ? normalizeLocalMediaId : normalizeStableId;
	const ref = normalizeId(asset._ref);
	if (ref) return { key: "_ref", id: ref };

	const id = normalizeId(asset.id);
	if (id) return { key: "id", id };

	return null;
}

function extractLocalMediaFileStorageKey(url: string, context: ExtractionContext): string | null {
	if (context.siteOrigin === undefined && isAbsoluteLocalMediaFileUrlCandidate(url)) {
		context.onAbsoluteLocalMediaUrlCandidate?.();
		return null;
	}
	return storageKeyFromLocalMediaFileUrl(url, context.siteOrigin);
}

/**
 * The storage key of an asset that names a local file by its URL instead of
 * its media id, as Markdown images and URL-only blocks do.
 */
function readPortableTextAssetFileUrl(
	asset: Record<string, unknown>,
	context: ExtractionContext,
): { key: "_ref" | "url"; storageKey: string } | null {
	for (const key of ["_ref", "url"] as const) {
		const value = asset[key];
		const storageKey =
			typeof value === "string" ? extractLocalMediaFileStorageKey(value, context) : null;
		if (storageKey) return { key, storageKey };
	}
	return null;
}

function normalizeProvider(value: unknown): string {
	const provider = readString(value)?.trim();
	return provider || "local";
}

function normalizeLocalMediaId(value: unknown): string | null {
	const id = normalizeStableId(value);
	if (!id) return null;
	return id.includes("/") ? null : id;
}

function normalizeStableId(value: unknown): string | null {
	if (typeof value !== "string") return null;
	const trimmed = value.trim();
	if (!trimmed) return null;
	if (URL_LIKE_RE.test(trimmed)) return null;
	if (trimmed.startsWith(INTERNAL_MEDIA_PREFIX)) return null;
	return trimmed;
}

function normalizeMimeValue(value: unknown): string | null {
	if (typeof value !== "string") return null;
	const normalized = normalizeMime(value);
	return normalized.includes("/") ? normalized : null;
}

function mediaKindFromMime(mimeType: string | null): MediaKind | null {
	if (!mimeType) return null;
	if (mimeType.startsWith("image/")) return "image";
	if (mimeType.startsWith("video/")) return "video";
	if (mimeType.startsWith("audio/")) return "audio";
	if (mimeType.startsWith("font/") || mimeType.startsWith("application/font-")) return "font";
	if (mimeType.startsWith("text/")) return "text";
	if (isDocumentMime(mimeType)) return "document";
	if (isArchiveMime(mimeType)) return "archive";
	return "other";
}

function isDocumentMime(mimeType: string): boolean {
	return (
		mimeType === "application/pdf" ||
		mimeType === "application/msword" ||
		mimeType === "application/rtf" ||
		mimeType === "application/vnd.ms-excel" ||
		mimeType === "application/vnd.ms-powerpoint" ||
		mimeType.startsWith("application/vnd.openxmlformats-officedocument.")
	);
}

function isArchiveMime(mimeType: string): boolean {
	return (
		mimeType === "application/zip" ||
		mimeType === "application/gzip" ||
		mimeType === "application/x-tar" ||
		mimeType === "application/x-7z-compressed" ||
		mimeType === "application/x-rar-compressed" ||
		mimeType === "application/vnd.rar"
	);
}

function readString(value: unknown): string | null {
	return typeof value === "string" ? value : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
