---
"emdash": patch
"@emdash-cms/plugin-test": patch
---

Reduces server chunk hash churn across identical Astro rebuilds and keeps admin locale UI and translation catalog modules out of the Cloudflare Worker startup bundle by loading visual editing toolbar translations on demand when the toolbar is injected.
