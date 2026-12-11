---
"@emdash-cms/cloudflare": patch
---

Fixes `GET /_image` skipping canonical URL redirects and `emdash:media:*` route cache tagging on Astro 7.5 when `@astrojs/cloudflare` 14.4+ uses split `build`/`runtime` image service configs or its `image-service-binding` entrypoint. Sites with a custom runtime image service continue to skip canonical redirects and media route cache tagging.
