---
"@emdash-cms/cloudflare": patch
"@emdash-cms/sandbox-workerd": patch
---

Refuses sandboxed plugin writes with the error code `SITE_READ_ONLY` while the site is in read-only mode. Nothing changes on sites that never turn the mode on.
