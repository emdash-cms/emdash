import type { Kysely } from "kysely";

import type { Database } from "../../database/types.js";
import { validateIdentifier } from "../../database/validate.js";
import { BlockTypeRegistry } from "../../schema/block-type-registry.js";
import type { BlockType } from "../../schema/block-types.js";
import { isStoragelessFieldRow } from "../../schema/types.js";
import { buildCanonicalSha256Fingerprint } from "./projection-fingerprint.js";
import type { MediaUsageExtractionField, MediaUsageExtractionSubField } from "./types.js";
import { CONTENT_SOURCE_SCHEMA_VERSION } from "./types.js";

export type ContentMediaUsageField = MediaUsageExtractionField;

export interface ContentMediaUsageFieldDiscovery {
	extractionFields: ContentMediaUsageField[];
	displayFieldSlugs: string[];
}

export async function buildContentMediaUsageFieldFingerprint(
	discovery: ContentMediaUsageFieldDiscovery,
): Promise<string> {
	const extractionFields = discovery.extractionFields
		.map((field) => ({
			slug: field.slug,
			type: field.type,
			...(field.type === "blocks"
				? {
						blockTypes: (field.blockTypes ?? []).map((type) => ({
							slug: type.slug,
							currentVersion: type.currentVersion,
							versions: type.versions.map((version) => ({
								version: version.version,
								fingerprint: version.fingerprint,
							})),
						})),
					}
				: {}),
			...(field.type === "repeater"
				? {
						subFields: (field.validation?.subFields ?? [])
							.map((subField) => ({ slug: subField.slug, type: subField.type }))
							.toSorted(compareFieldIdentity),
					}
				: {}),
		}))
		.toSorted(compareFieldIdentity);
	const result = await buildCanonicalSha256Fingerprint("media-usage-fields:v1:sha256:", {
		fingerprintVersion: 1,
		contentSourceSchemaVersion: CONTENT_SOURCE_SCHEMA_VERSION,
		extractionFields,
		displayFieldSlugs: discovery.displayFieldSlugs.toSorted(compareStrings),
	});
	return result.fingerprint;
}

export class MediaUsageFieldDiscoveryError extends Error {
	constructor(
		message: string,
		public code:
			| "INVALID_REPEATER_VALIDATION"
			| "INVALID_BLOCK_VALIDATION"
			| "UNSUPPORTED_BLOCK_DEFINITION",
	) {
		super(message);
		this.name = "MediaUsageFieldDiscoveryError";
	}
}

export interface ContentMediaUsageFieldRow {
	slug: string;
	type: string;
	validation: string | null;
}

const DISPLAY_FIELD_SLUGS = ["title", "name"] as const;
const SUPPORTED_TOP_LEVEL_TYPES = ["file", "image", "portableText", "string", "url"] as const;

type SupportedTopLevelType = (typeof SUPPORTED_TOP_LEVEL_TYPES)[number];

/**
 * Verify which collection identities still exist and load their raw field rows
 * in one LEFT JOIN query, so work processing avoids separate collection and
 * field lookups.
 */
export async function loadCurrentCollectionMediaUsageFieldRows(
	db: Kysely<Database>,
	collectionIds: readonly string[],
): Promise<Map<string, ContentMediaUsageFieldRow[]>> {
	const uniqueIds = [...new Set(collectionIds)];
	const byIdentity = new Map<string, ContentMediaUsageFieldRow[]>();
	for (let index = 0; index < uniqueIds.length; index += 50) {
		const batch = uniqueIds.slice(index, index + 50);
		const rows = await db
			.selectFrom("_emdash_collections as collection")
			.leftJoin("_emdash_fields as field", "field.collection_id", "collection.id")
			.select([
				"collection.id as collection_id",
				"collection.slug as collection_slug",
				"field.slug as slug",
				"field.type as type",
				"field.validation as validation",
			])
			.where("collection.id", "in", batch)
			.execute();
		for (const row of rows) {
			const identityKey = `${row.collection_id}\u0000${row.collection_slug}`;
			let fields = byIdentity.get(identityKey);
			if (!fields) {
				fields = [];
				byIdentity.set(identityKey, fields);
			}
			if (row.slug !== null && row.type !== null) {
				fields.push({ slug: row.slug, type: row.type, validation: row.validation });
			}
		}
	}
	return byIdentity;
}

export async function loadContentMediaUsageFields(
	db: Kysely<Database>,
	collectionSlug: string,
	collectionId?: string,
): Promise<ContentMediaUsageFieldDiscovery> {
	validateIdentifier(collectionSlug, "collection slug");

	let query = db
		.selectFrom("_emdash_fields")
		.innerJoin("_emdash_collections", "_emdash_collections.id", "_emdash_fields.collection_id")
		.select(["_emdash_fields.slug", "_emdash_fields.type", "_emdash_fields.validation"])
		.where("_emdash_collections.slug", "=", collectionSlug);
	if (collectionId !== undefined) query = query.where("_emdash_collections.id", "=", collectionId);
	return buildContentMediaUsageFieldDiscovery(db, await query.execute());
}

export async function buildContentMediaUsageFieldDiscovery(
	db: Kysely<Database>,
	rawRows: readonly ContentMediaUsageFieldRow[],
): Promise<ContentMediaUsageFieldDiscovery> {
	const rows = rawRows.filter((row) => !isStoragelessFieldRow(row));

	const extractionFields: ContentMediaUsageField[] = [];
	const rowBySlug = new Map<string, ContentMediaUsageFieldRow>();
	const allBlockTypes = rows.some((row) => row.type === "blocks")
		? await new BlockTypeRegistry(db).listBlockTypes()
		: [];

	for (const row of rows) {
		rowBySlug.set(row.slug, row);
		if (isSupportedTopLevelType(row.type)) {
			validateIdentifier(row.slug, "media usage field slug");
			extractionFields.push({ slug: row.slug, type: row.type });
			continue;
		}

		if (row.type === "repeater") {
			validateIdentifier(row.slug, "media usage field slug");
			const subFields = normalizeRepeaterMediaSubFields(row.validation);
			if (subFields.length > 0) {
				extractionFields.push({
					slug: row.slug,
					type: "repeater",
					validation: { subFields },
				});
			}
		}

		if (row.type === "blocks") {
			validateIdentifier(row.slug, "media usage field slug");
			const configured = parseBlockTypeSlugs(row.validation);
			const blockTypes = resolveMediaBlockTypes(allBlockTypes, configured);
			extractionFields.push({ slug: row.slug, type: "blocks", blockTypes });
		}
	}

	extractionFields.sort((a, b) => a.slug.localeCompare(b.slug));

	return {
		extractionFields,
		displayFieldSlugs: DISPLAY_FIELD_SLUGS.filter((slug) => {
			if (!rowBySlug.has(slug)) return false;
			validateIdentifier(slug, "media usage display field slug");
			return true;
		}),
	};
}

function parseBlockTypeSlugs(rawValidation: string | null): string[] {
	const validation = parseValidation(rawValidation, "block");
	if (!isRecord(validation)) {
		throw new MediaUsageFieldDiscoveryError(
			"Blocks field validation must be an object before media usage can be discovered",
			"INVALID_BLOCK_VALIDATION",
		);
	}
	const allowed = Array.isArray(validation.allowedTypes) ? validation.allowedTypes : [];
	const retired = Array.isArray(validation.retiredTypes) ? validation.retiredTypes : [];
	const values = [...allowed, ...retired];
	if (values.some((value) => typeof value !== "string")) {
		throw new MediaUsageFieldDiscoveryError(
			"Blocks field type lists must contain strings before media usage can be discovered",
			"INVALID_BLOCK_VALIDATION",
		);
	}
	return [...new Set(values)];
}

function resolveMediaBlockTypes(
	types: readonly BlockType[],
	slugs: readonly string[],
): BlockType[] {
	const bySlug = new Map(types.map((type) => [type.slug, type]));
	return slugs.map((slug) => {
		const type = bySlug.get(slug);
		if (!type || type.versions.some((version) => version.unsupportedTypes?.length)) {
			throw new MediaUsageFieldDiscoveryError(
				`Block type "${slug}" cannot be resolved for media usage`,
				"UNSUPPORTED_BLOCK_DEFINITION",
			);
		}
		return type;
	});
}

function normalizeRepeaterMediaSubFields(
	rawValidation: string | null,
): MediaUsageExtractionSubField[] {
	const validation = parseValidation(rawValidation, "repeater");
	if (!isRecord(validation) || !Array.isArray(validation.subFields)) return [];

	const subFields: MediaUsageExtractionSubField[] = [];
	for (const subField of validation.subFields) {
		if (!isRecord(subField)) continue;
		if (subField.type !== "image" && subField.type !== "string" && subField.type !== "url")
			continue;
		if (typeof subField.slug !== "string") continue;
		validateIdentifier(subField.slug, "media usage repeater sub-field slug");
		subFields.push({ slug: subField.slug, type: subField.type });
	}

	return subFields.toSorted((a, b) => a.slug.localeCompare(b.slug));
}

function parseValidation(rawValidation: string | null, kind: "block" | "repeater"): unknown {
	if (!rawValidation) return null;
	try {
		return JSON.parse(rawValidation);
	} catch {
		throw new MediaUsageFieldDiscoveryError(
			`${kind === "block" ? "Blocks" : "Repeater"} field validation must be valid JSON before media usage can be discovered`,
			kind === "block" ? "INVALID_BLOCK_VALIDATION" : "INVALID_REPEATER_VALIDATION",
		);
	}
}

function isSupportedTopLevelType(value: string): value is SupportedTopLevelType {
	return (SUPPORTED_TOP_LEVEL_TYPES as readonly string[]).includes(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function compareFieldIdentity(a: { slug: string }, b: { slug: string }): number {
	return compareStrings(a.slug, b.slug);
}

function compareStrings(a: string, b: string): number {
	return a < b ? -1 : a > b ? 1 : 0;
}
