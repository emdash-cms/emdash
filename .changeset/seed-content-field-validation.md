---
"emdash": patch
---

Fixes `emdash seed` storing content that violates collection field rules, and makes `emdash seed --validate` reject violations against collections declared in the seed. Errors now identify entry and field paths for invalid types, required values, ranges, select options, and unknown fields.

- Programmatic `validateSeed()` now checks content field values by default. Call `validateSeed(seed, { validateContent: false })` for the previous structural-only checks. Application already performs its own database-aware validation, so a separate `validateSeed()` pre-check is unnecessary for schema-only application or partial updates. Standalone validation still needs collection definitions in the seed to check content-only entries.
- When content is included, `applySeed()` checks it against the effective database and seed field definitions before writing seed data. The setup wizard and development setup bypass reject invalid included sample content with HTTP 400 `INVALID_SEED` and field paths rather than inserting it. Schema-only seeding and environment type generation ignore excluded sample content, and updates to existing entries may still omit required fields that are not being changed.
- Development setup bypass now reports structurally invalid seeds instead of silently skipping them and creating a session.

Correct invalid values in existing seeds before reapplying them. New seed translations must include required non-translatable values too: unlike runtime translation creation, seeding does not inherit these values from the source entry.
