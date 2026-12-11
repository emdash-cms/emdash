---
"@emdash-cms/cloudflare": patch
---

Fixes `GET /_image` on Astro 7.5 when `@astrojs/cloudflare` configures separate `build` and `runtime` image services. Sites using Cloudflare's built-in image services at runtime keep canonical URL redirects and media cache tagging, while sites configuring a custom runtime image service skip canonical redirects and media route cache tagging as before.
