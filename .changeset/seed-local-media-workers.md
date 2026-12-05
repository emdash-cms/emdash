---
"emdash": patch
---

Fixes local `$media.file` imports in the setup wizard and dev-bypass on Cloudflare Workers, including `astro dev`. Astro embeds referenced files from the seed directory so setup does not need runtime filesystem access. Embedded media increases the server bundle size and can exceed Cloudflare Workers script-size limits; use public URLs for large media collections.
