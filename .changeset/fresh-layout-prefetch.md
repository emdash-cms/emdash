---
"emdash": patch
---

Fixes redundant layout-data reads on Cloudflare sites using both the object cache and Astro's route cache. Layout prefetch now reads fresh data in the page render's cache scope instead of reading the object cache and forcing the render to load the same data again.
