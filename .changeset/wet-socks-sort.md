---
"emdash": patch
---

Fixes JPEG image requests using Astro's `f=jpg` parameter falling back to the full-size original on Cloudflare. Both `jpg` and `jpeg` now select JPEG output for image transformations.
