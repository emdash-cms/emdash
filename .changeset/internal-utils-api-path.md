---
"@emdash-cms/internal-utils": minor
"@emdash-cms/admin": patch
"emdash": patch
---

Removes the `emdash` server dependency on `@emdash-cms/admin/api-path` by moving the shared URL path encoding helpers into `@emdash-cms/internal-utils/api-path`, reducing cross-package coupling during server and Cloudflare Workers bundling. Existing imports from `@emdash-cms/admin/api-path` and `emdash/internal/api-path` continue to work unchanged.
