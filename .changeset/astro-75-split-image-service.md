---
"emdash": patch
---

Updates `GET /_image` for compatibility with Astro 7.5's split `{ build, runtime }` `AstroConfig["image"]["service"]` type and optional `service.config`. The endpoint now resolves the runtime image service and defaults omitted `service.config` to `{}` before invoking `parseURL` and `transform`, preserving stock Sharp detection, safe crop-position fallback, canonical URL redirects, media cache tagging, and custom runtime services across both flattened and split service configs.
