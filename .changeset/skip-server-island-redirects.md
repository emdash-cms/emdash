---
"emdash": patch
---

Fixes Astro server island requests being intercepted by catch-all EmDash redirect rules or logged as 404s. Redirect matching and 404 logging now skip Astro's internal server islands route (`/_server-islands/[name]` by default, or the custom route resolved from `serverIslands.routePrefix`).
