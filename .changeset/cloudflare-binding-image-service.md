---
"@emdash-cms/cloudflare": patch
---

Fixes `/_image` canonical query normalization and route caching of eligible variants during `astro dev` when using `@astrojs/cloudflare` 14.4+ with `imageService: "cloudflare-binding"` (including the adapter default).
