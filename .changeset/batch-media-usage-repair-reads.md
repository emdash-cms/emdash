---
"emdash": patch
---

Fixes `emdash media repair-usage` stalling on a large collection on D1. After a run stops with `CONTENT_USAGE_QUERY_LIMIT`, running it again now gets further each time instead of stopping at the same entry, so collections that could not finish before can finish. Repair still starts from the first entry on every run and has no cursor, so a collection too large to re-check within one request still needs [incremental maintenance recovery](https://docs.emdashcms.com/guides/media-library/#recover-an-interrupted-usage-repair).
