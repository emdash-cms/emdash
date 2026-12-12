---
"emdash": patch
"@emdash-cms/cloudflare": patch
---

Fixes D1 deployment migration target resolution for sites configured with `cloudflare.config.ts` (such as projects on `@astrojs/cloudflare` 15). `emdash migrate` now accepts `--cloudflare-config <path>` and `--cloudflare-mode <name>` (defaulting to `production`) alongside existing Wrangler config support, and `@emdash-cms/cloudflare` reads D1 bindings and `accountId` from the Cloudflare config file.
