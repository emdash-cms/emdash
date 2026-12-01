---
"emdash": patch
---

Fixes `emdash seed --validate` accepting content that violates the field rules of collections declared in the seed. Validation now reports entry and field paths for invalid types, required values, ranges, select options, and unknown fields. When content is included, `applySeed()` also checks it against the effective database and seed field definitions before writing seed data. Schema-only seeding is unchanged, and updates to existing entries may still omit required fields that are not being changed. Correct invalid values in existing seeds before reapplying them; standalone validation of content-only seeds still requires collection definitions in the seed.
