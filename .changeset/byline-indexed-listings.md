---
"emdash": patch
---

Improves `where: { byline }` collection listings on SQLite and Cloudflare D1 so a small page no longer scans the whole collection or all of a prolific creator's credits. Listings sorted by `published_at` or `created_at` can stop after filling the page, while excluding credits on drafts, deleted entries, and other locales.

The database migration backfills credit metadata and adds indexes and synchronization triggers. On large D1 sites, run `emdash migrate` before serving traffic after the upgrade; automatic migration respects the configured content-row limit.
