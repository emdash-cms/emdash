---
title: Default blocks on entry creation
type: feature-plan
status: proposed
authors:
  - Helio (@helio-cf)
discussion: null
initiative: null
created: 2026-12-16
---

# Default blocks on entry creation

## Problem and user case

Collections that compose pages with a `blocks` field always start new entries with an empty array (`[]`). For repeatable landing-page collections (product pages, solution pages, campaign templates), every entry starts from the same baseline blocks — such as Hero, Features, FAQ, and Call to Action.

Today `packages/core/src/schema/registry.ts` rejects any non-empty `defaultValue` on a `blocks` field, so editors face a blank canvas on every **Add New** and have to pick and order the same starter blocks by hand. Duplicating an existing entry helps only once a reference exists, and copies stale copy and media that must be scrubbed.

## Proposed behavior

A `blocks` field accepts an optional array of starter block specs in `defaultValue`:

```ts
{
	slug: "layout",
	label: "Layout",
	type: "blocks",
	defaultValue: [
		{ _type: "hero" },
		{ _type: "features", columns: 3 },
		{ _type: "cta" },
	],
	validation: {
		allowedTypes: ["hero", "features", "rich_text", "faq", "cta"],
		maxItems: 50,
	},
}
```

Each starter spec names `_type` (a slug in `validation.allowedTypes`) plus optional static sub-field overrides, omitting `_key` and `_version`.

- **Admin (`ContentEditor`):** When opening **Add New** (`isNew`), `defaultFieldValues(fields)` hydrates each starter spec via `createBlockValue(blockType, crypto.randomUUID())` (using `field.blockTypes`, already populated on `FieldDescriptor`), minting a fresh `_key`, targeting the active `currentVersion`, applying block-type field defaults, and overlaying any starter overrides. Editors can edit, reorder, duplicate, or delete the blocks freely.
- **Admin (`FieldEditor`):** Adds a **Default blocks** list under **Allowed block types** to add (including repeats), reorder, or remove starter block types. Unchecking an allowed type removes matching items from the unsaved starter list.
- **Database and API:** The SQL column default stays `"[]"`, and `POST /content/:collection` (API, CLI, seed imports, migrations) stays explicit — omitting the field still stores `[]`. Existing entries, translations, and `duplicateContent` are unaffected.

## Goals

- Pre-populate an ordered list of starter blocks when creating a new entry in the admin.
- Always mint fresh `_key`s and use each block type's active `currentVersion`.
- Allow repeating the same block type in the starter list.
- Support configuration through seeds, schema API, MCP, and the admin field editor.

## Non-goals

- Multiple named page templates per collection (better handled by an editor panel using `editorDraft.patch()` or a separate templates feature).
- Auto-injecting default blocks on server-side API, CLI, or seed writes when omitted.
- Locking starter blocks against editing, reordering, or deletion, or backfilling existing entries.

## Interfaces and compatibility

- **Schema registry (`packages/core/src/schema/registry.ts`):** Replace the `defaultValue.length > 0` rejection with validation of starter specs: array of objects with `_type` in `allowedTypes` (and not `retiredTypes`), no `_key`/`_version`, length `<= maxItems`, optional sub-field overrides valid against the active block version, duplicate `_type`s allowed.
- **Zod generator (`packages/core/src/schema/zod-generator.ts`):** Skip `.default(field.defaultValue)` for `blocks` fields in `generateFieldSchema()` so API writes do not inject unhydrated starter specs.
- **Persistence and tooling:** `Field.defaultValue` is already stored as JSON in `_emdash_fields.default_value` and wired through seeds, manifest, schema API, MCP, and transfer. No DB migration is needed.
- **Compatibility:** Fully additive; omitted or `[]` `defaultValue` keeps current behavior. Minor release of `emdash` and `@emdash-cms/admin`.

## Errors and edge cases

- Non-array `defaultValue`, missing `_type`, explicit `_key`/`_version`, disallowed/retired `_type`, or length `> maxItems` fail schema validation with `VALIDATION_ERROR` and path.
- `updateField` removing a type from `allowedTypes` while it remains in `defaultValue` fails with `VALIDATION_ERROR` unless `defaultValue` is updated in the same call.
- If a block type bumps `currentVersion` and drops an optional sub-field referenced by a starter override, admin hydration ignores the unknown key and schema updates flag it.
- Starter blocks with empty required sub-fields do not error on mount; normal `normalizeBlockArray()` validation runs on save/publish.

## Verification

- **Registry unit tests:** valid starter specs (with duplicates and overrides); rejection of invalid shape, `_key`/`_version`, disallowed/retired types, `> maxItems`, and dangling `allowedTypes` removals; SQL default remains `"[]"`.
- **Content / seed tests:** `POST /content/:collection` with omitted field persists `[]`; seed export/apply round-trips `defaultValue`.
- **Admin tests:** `ContentEditor` hydrates unique `_key`s and active `_version` on `isNew`, ignores existing `[]` entries; `FieldEditor` manages starter blocks and strips unchecked allowed types.
- **Manual:** Configure starter blocks in `demos/simple`, verify **Add New** populates and saves them cleanly, and confirm API create without the field still stores `[]`.

## Open questions

1. **Object specs vs. type slugs only:** Start with `{ _type, ...overrides }` (enabling pre-configured variants like `columns: 3`) or simpler `string[]` type slugs first?
2. **Field property:** Reuse `field.defaultValue` (no schema migration, skips Zod `.default()` for `blocks`) or introduce a dedicated property such as `defaultBlocks` / `validation.defaultTypes` to signal admin-only authoring defaults?
3. **Initial open/closed state in `BlocksField`:** Per [`blocks-field-redesign.md`](./blocks-field-redesign.md), should starter blocks on a new entry start collapsed, open the first block, or open blocks with empty required fields?
4. **API create behavior:** Confirm `POST /content/:collection` should stay explicit (`[]` when omitted) rather than hydrating starter blocks server-side.
