---
"emdash": patch
---

Fixes `page:metadata` and `page:fragments` hooks running three times instead of once when rendering a page with SEO panel data, avoiding repeated plugin work and database reads.
