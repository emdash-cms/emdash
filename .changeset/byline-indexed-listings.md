---
"emdash": patch
---

Fixes `getEmDashCollection()` listings filtered by `where: { byline }` on SQLite and Cloudflare D1 so a small page no longer scans the whole collection or all of a prolific creator's credits. Listings sorted by `published_at` or `created_at` can stop after filling the page, while excluding credits on drafts, deleted entries, and other locales.

Migration 102 adds a shared content-metadata table, credit indexes, and synchronization triggers for SQLite, D1, and PostgreSQL. Its bounded backfill counts `numberContentEntries + 5 × numberCredits` weighted rows: one metadata row per entry, plus one credit update and four index builds per credit.

On Cloudflare Workers, with any database adapter, automatic migration has a fixed, non-configurable limit of 5,000 weighted rows. Sites with more than about 1,000 byline credits exceed it; sites with fewer credits can also exceed it because entries count too. Above that limit, requests return 503 with `MigrationRowLimitError` until the migration is applied. Run `emdash migrate` before deploying the new build on those sites. The migration is safe to rerun after inspecting status if a D1 response is lost.
