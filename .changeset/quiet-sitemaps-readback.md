---
"emdash": patch
---

Reduces database reads when generating child sitemaps, especially on D1 sites with large collections. Single-locale sites skip unused translation lookups, and multilingual sites fetch off-page translations without rereading every published entry. Sitemap index generation and deep-page pagination still depend on collection size.
