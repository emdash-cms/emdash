---
"emdash": patch
---

Reduces server chunk hash churn across unchanged Astro rebuilds, keeps admin locale UI and server translation modules off the Cloudflare Worker startup path, and loads visual editing toolbar translations on demand in request middleware only when inserting a new server toolbar.
