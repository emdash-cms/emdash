/**
 * Schema/collection management handlers
 */

import type { Kysely } from "kysely";

import { backfillReferenceEdges } from "../../database/reference-backfill.js";
import { RelationRepository, type Relation } from "../../database/repositories/relation.js";
import {
	parseTaxonomyCollections,
	selectTaxonomyDefs,
} from "../../database/repositories/taxonomy-def.js";
import { withTransaction } from "../../database/transaction.js";
import type { Database } from "../../database/types.js";
import {
	invalidateCollectionCache,
	invalidateSchemaObjectCache,
} from "../../object-cache/index.js";
import { resolveEditorLayout, type ResolvedEditorLayout } from "../../schema/editor-layout.js";
import {
	SchemaRegistry,
	SchemaError,
	invalidateSchemaCache,
	type Collection,
	type Field,
	type CreateCollectionInput,
	type UpdateCollectionInput,
	type CreateFieldInput,
	type UpdateFieldInput,
	type CollectionWithFields,
	expandCollectionBlockFields,
} from "../../schema/index.js";
import { isMissingTableError } from "../../utils/db-errors.js";
import type { ApiResult } from "../types.js";
import { fieldsBoundToRelation, handleRelationDelete } from "./relations.js";

/** Maximum attempts to allocate a unique relation slug for a new reference
 * field: the base `${collection}_${field}` slug, then `_2` through `_5`. */
const RELATION_NAME_MAX_ATTEMPTS = 5;

/** True for SQLite UNIQUE / Postgres unique_violation messages — mirrors the
 * fingerprint used in the relations API handler. */
function isUniqueViolation(error: unknown): boolean {
	const message = error instanceof Error ? error.message.toLowerCase() : "";
	return message.includes("unique constraint failed") || message.includes("duplicate key");
}

/**
 * Create the relation definition backing a new reference field, retrying
 * with a numeric suffix on a name collision. Runs inside the caller's
 * transaction so the relation and the field row it backs commit or roll
 * back together.
 */
export async function createFieldRelation(
	trx: Kysely<Database>,
	collectionSlug: string,
	fieldSlug: string,
	fieldLabel: string,
	targetCollection: string,
	/** How many entries the new field may hold. `null` is unlimited. */
	maxChildrenPerParent: number | null = null,
): Promise<Relation> {
	const registry = new SchemaRegistry(trx);
	const relations = new RelationRepository(trx);

	const parent = await registry.getCollection(collectionSlug);
	if (!parent) {
		throw new SchemaError(`Collection "${collectionSlug}" not found`, "COLLECTION_NOT_FOUND");
	}

	if (!(await registry.getCollection(targetCollection))) {
		throw new SchemaError(
			`Target collection "${targetCollection}" not found`,
			"COLLECTION_NOT_FOUND",
		);
	}

	const baseSlug = `${collectionSlug}_${fieldSlug}`.slice(0, 63);
	for (let attempt = 0; attempt < RELATION_NAME_MAX_ATTEMPTS; attempt++) {
		const suffix = attempt === 0 ? "" : `_${attempt + 1}`;
		const slug = attempt === 0 ? baseSlug : `${baseSlug.slice(0, 63 - suffix.length)}${suffix}`;
		try {
			return await relations.create({
				slug,
				parentCollection: collectionSlug,
				childCollection: targetCollection,
				parentLabel: parent.label,
				parentLabelSingular: parent.labelSingular ?? null,
				childLabel: fieldLabel,
				maxChildrenPerParent,
			});
		} catch (error) {
			const isLastAttempt = attempt === RELATION_NAME_MAX_ATTEMPTS - 1;
			if (isLastAttempt || !isUniqueViolation(error)) throw error;
		}
	}
	throw new SchemaError("Could not allocate a unique relation name", "RELATION_NAME_CONFLICT");
}

/**
 * Every cache a field change can stale.
 *
 * The schema object-cache namespace is bumped here rather than only by the
 * collection routes: the render path's reference field map lives in that
 * namespace, so a field created, bound, relabelled or deleted would otherwise
 * keep resolving against the shape the collection used to have.
 */
function invalidateFieldCaches(collectionSlug: string): void {
	invalidateCollectionCache(collectionSlug);
	invalidateSchemaCache(collectionSlug);
	invalidateSchemaObjectCache();
}

/**
 * Bind a reference field that has no relation to one, and copy the selection its
 * column holds in as edges.
 *
 * The column is left in place but stops being written, so the field also stops
 * being `indexed` and `searchable`: an index over a frozen column would answer
 * content-list filters and searches from values that no longer change. Clearing
 * both here drops the field index and re-syncs FTS through `updateField`.
 */
export async function bindReferenceField(
	db: Kysely<Database>,
	collectionSlug: string,
	existing: Field,
	input: UpdateFieldInput,
	targetCollection: string,
): Promise<Field> {
	const label = input.label ?? existing.label;
	const maxChildren = input.validation?.multiple ? null : 1;

	return withTransaction(db, async (trx) => {
		const relation = await createFieldRelation(
			trx,
			collectionSlug,
			existing.slug,
			label,
			targetCollection,
			maxChildren,
		);
		const registry = new SchemaRegistry(trx);
		const updated = await registry.updateField(collectionSlug, existing.slug, {
			...input,
			indexed: false,
			searchable: false,
			validation: {
				...input.validation,
				relation: relation.slug,
				relationSide: "parent",
				targetCollection,
			},
		});

		await backfillReferenceEdges(trx, {
			parentCollection: collectionSlug,
			childCollection: targetCollection,
			fieldSlug: existing.slug,
			relationId: relation.id,
			maxChildren,
		});

		return updated;
	});
}

export interface CollectionListResponse {
	items: Collection[];
}

export interface CollectionResponse {
	item: Collection;
}

export type WithResolvedEditorLayout<T> = T & { resolvedEditorLayout: ResolvedEditorLayout };

export interface CollectionWithLayoutResponse {
	item: WithResolvedEditorLayout<Collection>;
}

export interface CollectionWithFieldsResponse {
	item: WithResolvedEditorLayout<CollectionWithFields>;
}

const RESOLVED_EDITOR_LAYOUT_READ_ONLY =
	"resolvedEditorLayout is read-only. Set editorLayout instead.";

function invalidEditorLayout(message: string) {
	return { success: false as const, error: { code: "INVALID_EDITOR_LAYOUT", message } };
}

/** The names of a site's taxonomies, in any locale, split by whether they apply to a collection. */
async function taxonomyNamesFor(
	db: Kysely<Database>,
	slug: string,
): Promise<{ taxonomies: string[]; otherTaxonomies: string[] }> {
	const taxonomies = new Set<string>();
	const otherTaxonomies = new Set<string>();
	try {
		for (const row of await selectTaxonomyDefs(db).execute()) {
			const applies = parseTaxonomyCollections(row.collections).includes(slug);
			(applies ? taxonomies : otherTaxonomies).add(row.name);
		}
	} catch (error) {
		if (!isMissingTableError(error)) throw error;
	}
	return { taxonomies: [...taxonomies], otherTaxonomies: [...otherTaxonomies] };
}

/** Add the collection's resolved editor layout, loading its fields unless given. */
export async function withResolvedEditorLayout<T extends Collection>(
	db: Kysely<Database>,
	collection: T,
	fields?: readonly Field[],
): Promise<WithResolvedEditorLayout<T>> {
	const [layoutFields, taxonomyNames] = await Promise.all([
		fields ?? new SchemaRegistry(db).listFields(collection.id),
		taxonomyNamesFor(db, collection.slug),
	]);
	return {
		...collection,
		resolvedEditorLayout: resolveEditorLayout({
			titleField: collection.titleField,
			editorLayout: collection.editorLayout,
			fields: layoutFields,
			...taxonomyNames,
		}),
	};
}

export interface FieldListResponse {
	items: Field[];
}

export interface FieldResponse {
	item: Field;
}

/**
 * List all collections
 */
export async function handleSchemaCollectionList(
	db: Kysely<Database>,
): Promise<ApiResult<CollectionListResponse>> {
	try {
		const registry = new SchemaRegistry(db);
		const items = await registry.listCollections();

		return {
			success: true,
			data: { items },
		};
	} catch {
		return {
			success: false,
			error: {
				code: "SCHEMA_LIST_ERROR",
				message: "Failed to list collections",
			},
		};
	}
}

/**
 * Get a collection by slug
 */
export async function handleSchemaCollectionGet(
	db: Kysely<Database>,
	slug: string,
	options?: { includeFields?: boolean },
): Promise<ApiResult<CollectionWithLayoutResponse | CollectionWithFieldsResponse>> {
	try {
		const registry = new SchemaRegistry(db);

		if (options?.includeFields) {
			const stored = await registry.getCollectionWithFields(slug);
			const expanded = stored ? await expandCollectionBlockFields(db, stored) : null;
			if (!expanded) {
				return {
					success: false,
					error: {
						code: "NOT_FOUND",
						message: `Collection not found: ${slug}`,
					},
				};
			}
			return {
				success: true,
				data: { item: await withResolvedEditorLayout(db, expanded, expanded.fields) },
			};
		}

		const collection = await registry.getCollection(slug);
		if (!collection) {
			return {
				success: false,
				error: {
					code: "NOT_FOUND",
					message: `Collection not found: ${slug}`,
				},
			};
		}

		return {
			success: true,
			data: { item: await withResolvedEditorLayout(db, collection) },
		};
	} catch (error) {
		if (error instanceof SchemaError) {
			return {
				success: false,
				error: { code: error.code, message: error.message, details: error.details },
			};
		}
		return {
			success: false,
			error: {
				code: "SCHEMA_GET_ERROR",
				message: "Failed to get collection",
			},
		};
	}
}

/**
 * Create a collection
 */
export async function handleSchemaCollectionCreate(
	db: Kysely<Database>,
	input: CreateCollectionInput & { editorLayout?: unknown; resolvedEditorLayout?: unknown },
): Promise<ApiResult<CollectionResponse>> {
	const { editorLayout, resolvedEditorLayout, ...collectionInput } = input;
	if (editorLayout !== undefined) {
		return invalidEditorLayout(
			"Set editorLayout after the collection's fields exist, with an update.",
		);
	}
	if (resolvedEditorLayout !== undefined) {
		return invalidEditorLayout(RESOLVED_EDITOR_LAYOUT_READ_ONLY);
	}
	try {
		const registry = new SchemaRegistry(db);
		const item = await registry.createCollection(collectionInput);

		return {
			success: true,
			data: { item },
		};
	} catch (error) {
		if (error instanceof SchemaError) {
			return {
				success: false,
				error: {
					code: error.code,
					message: error.message,
					details: error.details,
				},
			};
		}
		console.error("[emdash] Failed to create collection:", error);
		return {
			success: false,
			error: {
				code: "SCHEMA_CREATE_ERROR",
				message: "Failed to create collection",
			},
		};
	}
}

/**
 * Update a collection
 */
export async function handleSchemaCollectionUpdate(
	db: Kysely<Database>,
	slug: string,
	input: UpdateCollectionInput & { resolvedEditorLayout?: unknown },
): Promise<ApiResult<CollectionWithLayoutResponse>> {
	const { resolvedEditorLayout, ...collectionInput } = input;
	if (resolvedEditorLayout !== undefined) {
		return invalidEditorLayout(RESOLVED_EDITOR_LAYOUT_READ_ONLY);
	}
	try {
		const registry = new SchemaRegistry(db);
		const collection = await registry.updateCollection(slug, collectionInput);

		return {
			success: true,
			data: { item: await withResolvedEditorLayout(db, collection) },
		};
	} catch (error) {
		if (error instanceof SchemaError) {
			return {
				success: false,
				error: {
					code: error.code,
					message: error.message,
					details: error.details,
				},
			};
		}
		return {
			success: false,
			error: {
				code: "SCHEMA_UPDATE_ERROR",
				message: "Failed to update collection",
			},
		};
	}
}

/**
 * Delete a collection
 */
export async function handleSchemaCollectionDelete(
	db: Kysely<Database>,
	slug: string,
	options?: { force?: boolean },
): Promise<ApiResult<{ success: boolean }>> {
	try {
		const registry = new SchemaRegistry(db);

		// Nothing below can be undone on D1, so a delete that will be refused has
		// to be refused before the first relation goes.
		await registry.assertCollectionDeletable(slug, options);

		// A relation with this collection on either end cannot outlive it: its
		// edges point at content that is about to be dropped, and the reference
		// fields viewing it — including ones on the *other* collection — would be
		// left addressing a collection that no longer exists. The admin lists both
		// before confirming. Relations go first, so an interrupted delete leaves a
		// collection with fewer relations rather than a dropped table with
		// relations still pointing at it.
		const relations = new RelationRepository(db);
		for (const relation of await relations.findForCollection(slug)) {
			const removed = await handleRelationDelete(db, relation.id);
			if (!removed.success) return removed;
		}

		await registry.deleteCollection(slug, options);

		return {
			success: true,
			data: { success: true },
		};
	} catch (error) {
		if (error instanceof SchemaError) {
			return {
				success: false,
				error: {
					code: error.code,
					message: error.message,
					details: error.details,
				},
			};
		}
		return {
			success: false,
			error: {
				code: "SCHEMA_DELETE_ERROR",
				message: "Failed to delete collection",
			},
		};
	}
}

/**
 * List fields for a collection
 */
export async function handleSchemaFieldList(
	db: Kysely<Database>,
	collectionSlug: string,
): Promise<ApiResult<FieldListResponse>> {
	try {
		const registry = new SchemaRegistry(db);
		const stored = await registry.getCollectionWithFields(collectionSlug);

		if (!stored) {
			return {
				success: false,
				error: {
					code: "NOT_FOUND",
					message: `Collection not found: ${collectionSlug}`,
				},
			};
		}

		const items = (await expandCollectionBlockFields(db, stored)).fields;

		return {
			success: true,
			data: { items },
		};
	} catch (error) {
		if (error instanceof SchemaError) {
			return {
				success: false,
				error: { code: error.code, message: error.message, details: error.details },
			};
		}
		return {
			success: false,
			error: {
				code: "SCHEMA_FIELD_LIST_ERROR",
				message: "Failed to list fields",
			},
		};
	}
}

/**
 * Get a field
 */
export async function handleSchemaFieldGet(
	db: Kysely<Database>,
	collectionSlug: string,
	fieldSlug: string,
): Promise<ApiResult<FieldResponse>> {
	try {
		const registry = new SchemaRegistry(db);
		const collection = await registry.getCollectionWithFields(collectionSlug);
		const item = collection
			? (await expandCollectionBlockFields(db, collection)).fields.find(
					(field) => field.slug === fieldSlug,
				)
			: null;

		if (!item) {
			return {
				success: false,
				error: {
					code: "NOT_FOUND",
					message: `Field not found: ${fieldSlug} in collection ${collectionSlug}`,
				},
			};
		}

		return {
			success: true,
			data: { item },
		};
	} catch (error) {
		if (error instanceof SchemaError) {
			return {
				success: false,
				error: { code: error.code, message: error.message, details: error.details },
			};
		}
		return {
			success: false,
			error: {
				code: "SCHEMA_FIELD_GET_ERROR",
				message: "Failed to get field",
			},
		};
	}
}

/**
 * Resolve which end of `relation` a field on `collectionSlug` sits on.
 *
 * The side is only a choice when both ends are the same collection — a
 * self-referential relation such as related posts. Anywhere else the matching
 * end decides it, and an explicit side that disagrees is a client error rather
 * than something to silently override.
 */
function resolveBindingSide(
	relation: Relation,
	collectionSlug: string,
	requested: "parent" | "child" | undefined,
): { side: "parent" | "child"; targetCollection: string } | { error: string } {
	const isParent = relation.parentCollection === collectionSlug;
	const isChild = relation.childCollection === collectionSlug;

	if (!isParent && !isChild) {
		return {
			error: `Relation '${relation.slug}' does not touch collection '${collectionSlug}'`,
		};
	}

	if (isParent && isChild) {
		const side = requested ?? "parent";
		return {
			side,
			targetCollection: side === "parent" ? relation.childCollection : relation.parentCollection,
		};
	}

	const side = isParent ? "parent" : "child";
	if (requested && requested !== side) {
		return {
			error: `Collection '${collectionSlug}' is the ${side} of relation '${relation.slug}'`,
		};
	}

	return {
		side,
		targetCollection: isParent ? relation.childCollection : relation.parentCollection,
	};
}

/**
 * Create a reference field that views an existing relation.
 *
 * Only one field may view a relation from a given end: two pickers writing the
 * same link set have no defined merge, and the second would silently overwrite
 * the first on every save.
 */
async function createBoundReferenceField(
	db: Kysely<Database>,
	collectionSlug: string,
	input: CreateFieldInput,
	relationSlug: string,
): Promise<ApiResult<FieldResponse>> {
	const relation = await new RelationRepository(db).findBySlug(relationSlug);
	if (!relation) {
		return {
			success: false,
			error: { code: "NOT_FOUND", message: `Relation '${relationSlug}' not found` },
		};
	}

	const resolved = resolveBindingSide(relation, collectionSlug, input.validation?.relationSide);
	if ("error" in resolved) {
		return { success: false, error: { code: "VALIDATION_ERROR", message: resolved.error } };
	}

	const bound = await fieldsBoundToRelation(db, relation.slug);
	const taken = bound.find((field) => field.side === resolved.side);
	if (taken) {
		return {
			success: false,
			error: {
				code: "CONFLICT",
				message: `Relation '${relation.slug}' is already picked from by ${taken.collectionSlug}.${taken.fieldSlug}`,
			},
		};
	}

	const item = await new SchemaRegistry(db).createField(collectionSlug, {
		...input,
		validation: {
			...input.validation,
			relation: relation.slug,
			relationSide: resolved.side,
			targetCollection: resolved.targetCollection,
		},
	});

	invalidateFieldCaches(collectionSlug);

	return { success: true, data: { item } };
}

/**
 * Create a field
 */
export async function handleSchemaFieldCreate(
	db: Kysely<Database>,
	collectionSlug: string,
	input: CreateFieldInput,
): Promise<ApiResult<FieldResponse>> {
	try {
		if (input.type === "reference" && input.validation?.relation) {
			return await createBoundReferenceField(db, collectionSlug, input, input.validation.relation);
		}

		if (input.type === "reference") {
			const targetCollection = input.validation?.targetCollection;
			if (!targetCollection) {
				return {
					success: false,
					error: {
						code: "VALIDATION_ERROR",
						message: "Reference field requires a target collection",
					},
				};
			}

			// The relation def and the field row it backs must commit or roll
			// back together — a field without its relation (or vice versa) is
			// an inconsistent reference field.
			const item = await withTransaction(db, async (trx) => {
				// A single-reference field is a one-to-many relation: the limit is the
				// relation's, so binding its other end later sees the same rule.
				const relation = await createFieldRelation(
					trx,
					collectionSlug,
					input.slug,
					input.label,
					targetCollection,
					input.validation?.multiple ? null : 1,
				);
				const registry = new SchemaRegistry(trx);
				return registry.createField(collectionSlug, {
					...input,
					validation: {
						...input.validation,
						relation: relation.slug,
						relationSide: "parent" as const,
						targetCollection,
					},
				});
			});

			// Content snapshots embed field values; a column change invalidates them.
			invalidateFieldCaches(collectionSlug);

			return {
				success: true,
				data: { item },
			};
		}

		const registry = new SchemaRegistry(db);
		const item = await registry.createField(collectionSlug, input);

		// Content snapshots embed field values; a column change invalidates them.
		invalidateFieldCaches(collectionSlug);

		return {
			success: true,
			data: { item },
		};
	} catch (error) {
		if (error instanceof SchemaError) {
			return {
				success: false,
				error: {
					code: error.code,
					message: error.message,
					details: error.details,
				},
			};
		}
		return {
			success: false,
			error: {
				code: "SCHEMA_FIELD_CREATE_ERROR",
				message: "Failed to create field",
			},
		};
	}
}

/**
 * Update a field
 */
export async function handleSchemaFieldUpdate(
	db: Kysely<Database>,
	collectionSlug: string,
	fieldSlug: string,
	input: UpdateFieldInput,
): Promise<ApiResult<FieldResponse>> {
	try {
		const lookupRegistry = new SchemaRegistry(db);
		const existing = await lookupRegistry.getField(collectionSlug, fieldSlug);
		const relationSlug = existing?.type === "reference" ? existing.validation?.relation : undefined;
		const relationSide = existing?.validation?.relationSide;

		if (existing && relationSlug) {
			// The relation's childCollection is immutable — a reference field's
			// target collection can't change after the relation is wired up.
			const nextTargetCollection = input.validation?.targetCollection;
			if (
				nextTargetCollection !== undefined &&
				nextTargetCollection !== existing.validation?.targetCollection
			) {
				return {
					success: false,
					error: {
						code: "VALIDATION_ERROR",
						message: "Cannot change the target collection of an existing reference field",
					},
				};
			}

			// `relation` and `targetCollection` are immutable identity for a wired
			// reference field. An update that sends `validation: null` or a partial
			// validation object omitting these keys must not be allowed to clear
			// them -- registry.updateField() writes whatever is passed verbatim,
			// which would otherwise orphan the relation row and its edges.
			const updateInput =
				input.validation !== undefined
					? {
							...input,
							validation: {
								...input.validation,
								relation: existing.validation?.relation,
								relationSide: existing.validation?.relationSide,
								targetCollection: existing.validation?.targetCollection,
							},
						}
					: input;

			const item = await withTransaction(db, async (trx) => {
				const registry = new SchemaRegistry(trx);
				const updated = await registry.updateField(collectionSlug, fieldSlug, updateInput);

				if (input.label !== undefined && input.label !== existing.label) {
					const relations = new RelationRepository(trx);
					const relation = await relations.findBySlug(relationSlug);
					// The field's label is the role name for the side it binds, so
					// renaming the field renames that role and leaves the other alone.
					if (relation) {
						await relations.update(
							relation.id,
							relationSide === "child" ? { parentLabel: input.label } : { childLabel: input.label },
						);
					}
				}

				return updated;
			});

			invalidateFieldCaches(collectionSlug);

			return {
				success: true,
				data: { item },
			};
		}

		// Giving an unbound reference field a target collection binds it: a field
		// created before relations existed, or one whose target could not be
		// resolved on upgrade, becomes a picker here rather than needing to be
		// deleted and recreated.
		const bindTarget = existing?.type === "reference" ? input.validation?.targetCollection : null;
		if (existing && bindTarget) {
			const item = await bindReferenceField(db, collectionSlug, existing, input, bindTarget);
			invalidateFieldCaches(collectionSlug);
			return { success: true, data: { item } };
		}

		const registry = new SchemaRegistry(db);
		const item = await registry.updateField(collectionSlug, fieldSlug, input);

		invalidateFieldCaches(collectionSlug);

		return {
			success: true,
			data: { item },
		};
	} catch (error) {
		if (error instanceof SchemaError) {
			return {
				success: false,
				error: {
					code: error.code,
					message: error.message,
					details: error.details,
				},
			};
		}
		return {
			success: false,
			error: {
				code: "SCHEMA_FIELD_UPDATE_ERROR",
				message: "Failed to update field",
			},
		};
	}
}

/**
 * Delete a field
 */
/**
 * Delete a field.
 *
 * For a reference field, `deleteRelation` also takes the relation, its edges,
 * and the field bound to its other side. It is opt-in on the wire and checked
 * by default in the admin's confirm dialog, which enumerates what goes first.
 */
export async function handleSchemaFieldDelete(
	db: Kysely<Database>,
	collectionSlug: string,
	fieldSlug: string,
	options?: { deleteRelation?: boolean },
): Promise<ApiResult<{ success: boolean }>> {
	try {
		const lookupRegistry = new SchemaRegistry(db);
		const existing = await lookupRegistry.getField(collectionSlug, fieldSlug);
		const relationSlug = existing?.type === "reference" ? existing.validation?.relation : undefined;

		if (relationSlug && options?.deleteRelation) {
			// Taking the relation takes its edges and the field bound to its other
			// side, so route through the shared cascade rather than deleting the
			// field here and the relation separately.
			const relations = new RelationRepository(db);
			const relation = await relations.findBySlug(relationSlug);
			if (relation) {
				const result = await handleRelationDelete(db, relation.id);
				if (!result.success) return result;
				invalidateFieldCaches(collectionSlug);
				return { success: true, data: { success: true } };
			}
		}

		const registry = new SchemaRegistry(db);
		await registry.deleteField(collectionSlug, fieldSlug);

		invalidateFieldCaches(collectionSlug);

		return {
			success: true,
			data: { success: true },
		};
	} catch (error) {
		if (error instanceof SchemaError) {
			return {
				success: false,
				error: {
					code: error.code,
					message: error.message,
					details: error.details,
				},
			};
		}
		return {
			success: false,
			error: {
				code: "SCHEMA_FIELD_DELETE_ERROR",
				message: "Failed to delete field",
			},
		};
	}
}

/**
 * Reorder collections in the admin sidebar
 */
export async function handleSchemaCollectionReorder(
	db: Kysely<Database>,
	slugs: string[],
): Promise<ApiResult<{ success: boolean }>> {
	try {
		const registry = new SchemaRegistry(db);
		await registry.reorderCollections(slugs);

		return {
			success: true,
			data: { success: true },
		};
	} catch (error) {
		if (error instanceof SchemaError) {
			return {
				success: false,
				error: {
					code: error.code,
					message: error.message,
					details: error.details,
				},
			};
		}
		console.error("[emdash] Failed to reorder collections:", error);
		return {
			success: false,
			error: {
				code: "SCHEMA_COLLECTION_REORDER_ERROR",
				message: "Failed to reorder collections",
			},
		};
	}
}

/**
 * Reorder fields
 */
export async function handleSchemaFieldReorder(
	db: Kysely<Database>,
	collectionSlug: string,
	fieldSlugs: string[],
): Promise<ApiResult<{ success: boolean }>> {
	try {
		const registry = new SchemaRegistry(db);
		await registry.reorderFields(collectionSlug, fieldSlugs);

		return {
			success: true,
			data: { success: true },
		};
	} catch (error) {
		if (error instanceof SchemaError) {
			return {
				success: false,
				error: {
					code: error.code,
					message: error.message,
					details: error.details,
				},
			};
		}
		return {
			success: false,
			error: {
				code: "SCHEMA_FIELD_REORDER_ERROR",
				message: "Failed to reorder fields",
			},
		};
	}
}

// ============================================
// Orphaned Table Discovery
// ============================================

export interface OrphanedTable {
	slug: string;
	tableName: string;
	rowCount: number;
}

export interface OrphanedTableListResponse {
	items: OrphanedTable[];
}

/**
 * List orphaned content tables
 */
export async function handleOrphanedTableList(
	db: Kysely<Database>,
): Promise<ApiResult<OrphanedTableListResponse>> {
	try {
		const registry = new SchemaRegistry(db);
		const items = await registry.discoverOrphanedTables();

		return {
			success: true,
			data: { items },
		};
	} catch (error) {
		console.error("[emdash] Failed to list orphaned tables:", error);
		return {
			success: false,
			error: {
				code: "ORPHAN_LIST_ERROR",
				message: "Failed to list orphaned tables",
			},
		};
	}
}

/**
 * Register an orphaned table as a collection
 */
export async function handleOrphanedTableRegister(
	db: Kysely<Database>,
	slug: string,
	options?: {
		label?: string;
		labelSingular?: string;
		description?: string;
	},
): Promise<ApiResult<CollectionResponse>> {
	try {
		const registry = new SchemaRegistry(db);
		const item = await registry.registerOrphanedTable(slug, options);

		return {
			success: true,
			data: { item },
		};
	} catch (error) {
		if (error instanceof SchemaError) {
			return {
				success: false,
				error: {
					code: error.code,
					message: error.message,
					details: error.details,
				},
			};
		}
		return {
			success: false,
			error: {
				code: "ORPHAN_REGISTER_ERROR",
				message: "Failed to register orphaned table",
			},
		};
	}
}
