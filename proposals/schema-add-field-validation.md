---
title: Pass field validation rules in schema add-field
type: feature-plan
status: proposed
authors:
  - Shubham Bhamare (@theshubh77)
discussion: null
created: 2026-11-29
---

# Pass field validation rules in schema add-field

## Problem and user case

`emdash schema add-field` sends only `slug`, `type`, `label`, and `required` to `EmDashClient.createField()`. It has no flag for `validation`, so CLI users cannot define repeater `subFields`, `minItems`, or `maxItems`, `select` or `multiSelect` `options`, `reference` `targetCollection` or `relation` bindings, image `allowedMimeTypes`, `blocks` `allowedTypes`, or scalar constraints (`min`, `max`, `minLength`, `maxLength`, `pattern`).

Its `--type` help text (`string, text, number, integer, boolean, datetime, image, reference, portableText, json`) also omits `repeater` and six other field types in `FIELD_TYPES` (`url`, `select`, `multiSelect`, `file`, `slug`, and `blocks`).

Because `emdash seed` apply only opens local SQLite files via `--database`, deployments using PostgreSQL or remote Cloudflare D1 have to fall back to the Admin UI or hand-written REST requests to add configured repeater, select, or reference fields. Issue [#4886](https://github.com/emdash-cms/emdash/issues/4886) tracks both gaps; item 1 (`seed --validate`) shipped in [#4888](https://github.com/emdash-cms/emdash/pull/4888), leaving `schema add-field` open for an agreed CLI interface.

## Proposed behavior

Add `--validation <json>` and `--validation-file <path>` to `emdash schema add-field <collection> <field>`, derive the `--type` help text from `FIELD_TYPES`, and surface server `validation` issue paths in CLI errors.

The following examples create a repeater field inline and from a JSON file:

```sh
npx emdash schema add-field posts tldr_bullets --type repeater --label "TLDR" \
  --validation '{"subFields":[{"slug":"text","label":"Bullet","type":"text","required":false}],"minItems":1,"maxItems":5}'

npx emdash schema add-field posts links --type repeater --validation-file ./links-validation.json
```

When neither flag is passed, `schema add-field` omits `validation` and sends the same request body as before. When the server returns `VALIDATION_ERROR` with `details.issues`, the CLI formats each issue's `path` and `message` alongside `error.message` so callers see which rule failed.

## Goals

- Support passing any `FieldValidation` object accepted by `POST /_emdash/api/schema/collections/{slug}/fields` from `emdash schema add-field`.
- Keep the CLI validation shape identical to the REST API and seed format rather than introducing a separate field-definition syntax.
- Keep `emdash schema add-field --help` aligned with `FIELD_TYPES` in `packages/core/src/schema/types.ts`.
- Reject malformed, non-object, or conflicting validation flags locally before sending an HTTP request, and print specific validation issue paths when the server rejects a payload.

## Non-goals

- Adding a repeater-specific shorthand such as `--sub-field slug:type[:label]`. Shorthand flags cannot express `required`, `options`, or `allowedMimeTypes` without inventing extra syntax, and could still be proposed separately as sugar over `validation.subFields`.
- Adding `--validation-stdin` or other top-level field creation flags (`--unique`, `--searchable`, `--indexed`, `--translatable`, `--default-value`, `--widget`, `--options`, `--sort-order`).
- Adding a `schema update-field` command or changing `createFieldBody` and `repeaterSubFieldSchema` server validation rules.
- Extending `emdash seed` apply to connect directly to PostgreSQL or remote D1.

## Interfaces and compatibility

The change is additive and backwards-compatible, scoped to the `emdash` CLI (`packages/core/src/cli/commands/schema.ts`):

- `--validation <json>`: optional string parsed as a JSON object and passed as `validation` to `EmDashClient.createField()`.
- `--validation-file <path>`: optional string path to a UTF-8 JSON file parsed as a JSON object and passed as `validation` to `EmDashClient.createField()`.
- `--type`: help description generated from `FIELD_TYPES.join(", ")`, adding `url`, `select`, `multiSelect`, `file`, `slug`, `repeater`, and `blocks`.

No changes are made to `EmDashClient.createField()`, `createFieldBody`, REST endpoints, database schema, or stored data. Existing `schema add-field` scripts continue to send `{ slug, type, label, required }`.

The implementation PR updates `docs/src/content/docs/reference/cli.mdx` (`schema add-field` options and example) and includes a `minor` changeset for `emdash`.

## Errors and edge cases

- **Both flags passed (`--validation` and `--validation-file`):** fail before any request with exit code `1` and `Provide either --validation or --validation-file, not both`.
- **Empty or malformed inline JSON (`--validation ""` or invalid syntax):** fail before any request with exit code `1` and `Invalid JSON in --validation argument`.
- **Missing/unreadable file or malformed file JSON (`--validation-file`):** fail before any request with exit code `1` (propagating the file-read error or `Invalid JSON in file: <path>`).
- **Non-object JSON (`null`, `[]`, string, number, boolean):** fail before any request with exit code `1` and `Validation rules must be a JSON object`.
- **Server validation rejection (`400 VALIDATION_ERROR`):** e.g., an unsupported repeater sub-field `type`, empty `subFields`, `minItems > maxItems`, or missing `targetCollection` on `reference`. Exit code `1` and print `<error.message>: <path>: <message>; ...` when `details.issues` is non-empty.
- **Repeater without `--validation` or `--validation-file`:** `createFieldBody` allows omitting `validation` (`fieldValidation.nullable()`), so the CLI leaves type-specific validation rules on the server rather than duplicating them client-side.

## Verification

- Unit tests in `packages/core/tests/unit/cli/schema-commands.test.ts` covering `readValidationInput` (absent flags, inline JSON, file input, mutual exclusivity, malformed JSON, missing file, non-object JSON values) and `formatSchemaCliError` (`details.issues` formatting and fallback).
- CLI integration tests in `packages/core/tests/integration/cli/cli.test.ts` and `help.test.ts` verifying:
  - `emdash schema add-field --help` lists `repeater`, `--validation`, and `--validation-file`;
  - creating repeater fields with `--validation` and `--validation-file` persists `subFields`, `minItems`, `maxItems`, and select sub-field `options`;
  - an invalid repeater sub-field `type` exits non-zero with `validation.subFields.0.type` on stderr.
- Documentation build verification after updating `docs/src/content/docs/reference/cli.mdx`, plus `pnpm format`, `pnpm build`, `pnpm typecheck`, and lint checks.
