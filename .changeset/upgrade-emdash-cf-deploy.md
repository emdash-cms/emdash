---
"upgrade-emdash": patch
---

Updates the fallback deployment instruction in `.emdash/UPGRADE.md` to run `cf deploy --prebuilt` through the project's package manager on Cloudflare Workers (for example `pnpm exec cf deploy --prebuilt`), alongside `wrangler deploy` for projects on `@astrojs/cloudflare` 14.
