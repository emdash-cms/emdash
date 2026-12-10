---
"@emdash-cms/internal-utils": minor
"@emdash-cms/admin": patch
"emdash": patch
---

Moves the shared URL path encoding helpers into `@emdash-cms/internal-utils/api-path` so `emdash` no longer pulls them from `@emdash-cms/admin`. Existing imports from `@emdash-cms/admin/api-path` and `emdash/internal/api-path` continue to work unchanged.
