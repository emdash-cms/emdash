---
"emdash": patch
---

Fixes `GET /_image` on Astro 7.5 when an adapter or site configures separate `build` and `runtime` image services. Sites using Astro's built-in Sharp image service at runtime keep canonical URL redirects, media cache tagging, and safe crop-position fallback, while custom runtime image services continue to receive their own query parameters and service configuration unchanged.
