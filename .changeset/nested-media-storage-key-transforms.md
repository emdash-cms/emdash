---
"emdash": patch
---

Fixes image optimization, route-cache tagging, and `publicUrl` rewriting for media stored under nested storage keys (keys containing `/`, such as S3 folder prefixes). Previously, nested keys were skipped by the image components, returned `404` from `/_image`, and bypassed media route caching.
