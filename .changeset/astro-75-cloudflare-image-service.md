---
"@emdash-cms/cloudflare": patch
---

Fixes `GET /_image` skipping canonical URL redirects and `emdash:media:*` route cache tagging in dev when `@astrojs/cloudflare` 14.4+ exports its `@astrojs/cloudflare/image-service-binding` entrypoint (or when a split `{ build, runtime }` image service config is passed). Sites with a custom runtime image service continue to skip canonical redirects and media route cache tagging.
