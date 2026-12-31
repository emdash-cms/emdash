---
"emdash": patch
---

Reduces rows read on deep cursor pages of `getEmDashCollection()` on SQLite, libSQL, D1 and Durable Objects. This applies to lists with a `limit`, no `where` filters and either the default order or a single `created_at` sort in either direction. Locales with additional Astro codes mapped to the same path keep the previous query.
