---
"emdash": patch
"@emdash-cms/cloudflare": patch
---

Fixes D1 deployment migration target resolution for sites configured with `cloudflare.config.ts` (such as projects on `@astrojs/cloudflare` 15). `emdash migrate` now accepts `--cloudflare-config <path>` and `--cloudflare-mode <name>` (defaulting to `production`) alongside existing Wrangler config support, and `@emdash-cms/cloudflare` reads D1 bindings and `accountId` from the Cloudflare config file. Config-only targeting requires a database UUID (`id`) on the D1 binding in `cloudflare.config.ts`; otherwise pass `--d1 <database-uuid>` explicitly.
