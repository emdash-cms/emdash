---
"create-emdash": patch
---

Updates Cloudflare template scaffolding to toggle sandboxed plugins (`LOADER: bindings.workerLoader()`) in `cloudflare.config.ts` when present, falling back to `wrangler.jsonc` for older templates.
