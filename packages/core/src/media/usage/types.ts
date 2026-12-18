import type { BlockType } from "../../schema/block-types.js";
import type { FieldType } from "../../schema/types.js";

export const CONTENT_SOURCE_SCHEMA_VERSION = 2;

export type MediaKind =
	| "image"
	| "video"
	| "audio"
	| "document"
	| "archive"
	| "font"
	| "text"
	| "other";

export type MediaUsageReferenceType =
	| "image_field"
	| "file_field"
	| "portable_text_image"
	| "portable_text_video"
	| "link";

export interface MediaUsageExtractionSubField {
	slug: string;
	type: FieldType;
	label?: string;
}

export interface MediaUsageExtractionValidation {
	subFields?: readonly MediaUsageExtractionSubField[];
}

export interface MediaUsageExtractionField {
	slug: string;
	type: FieldType;
	validation?: MediaUsageExtractionValidation | null;
	blockTypes?: readonly BlockType[];
}

export interface ExtractMediaUsageOccurrencesInput {
	fields: readonly MediaUsageExtractionField[];
	data: Record<string, unknown>;
	siteOrigin?: string;
	onAbsoluteLocalMediaUrlCandidate?: () => void;
}

export interface ExtractedMediaUsageOccurrence {
	fieldSlug: string;
	fieldPath: string;
	occurrenceIndex: number;
	referenceType: MediaUsageReferenceType;
	mediaId: string | null;
	provider: string;
	providerAssetId: string;
	mediaKind: MediaKind | null;
	mimeType: string | null;
	/**
	 * Set when a local file is named by its URL rather than its media id. The
	 * occurrence has no media id until the key is matched to a media item.
	 */
	storageKey?: string;
}
