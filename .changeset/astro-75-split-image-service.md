---
"emdash": patch
---

Fixes `GET /_image` failing on Astro 7.5 when an adapter or site configures separate `build` and `runtime` image services or omits `service.config`. The endpoint now resolves the runtime image service and normalizes missing `service.config` to `{}` before invoking `parseURL` and `transform`, so stock Sharp detection, safe crop-position fallback, canonical URL redirects, and media cache tagging keep working while custom runtime services keep their own query parameters and configuration.
