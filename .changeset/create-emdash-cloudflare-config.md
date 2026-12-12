---
"create-emdash": patch
---

Updates Cloudflare template scaffolding to toggle canonical `LOADER: bindings.workerLoader()` lines in `cloudflare.config.ts` when present, falling back to `wrangler.jsonc` for older templates. Warns if a `cloudflare.config.ts` file does not contain a canonical `LOADER` declaration that can be enabled or disabled automatically.
