---
"emdash": patch
---

Fixes search pagination, suggestion limits, and full-text index maintenance edge cases across `search()`, `searchCollection()`, `/_emdash/api/search`, and `/_emdash/api/search/suggest`:

- Clamps search and suggestion `limit` values to `1–10,000` so non-positive limits cannot loop on an empty page or trigger unbounded SQLite queries.
- Omits `nextCursor` when the next page would pass the `10,000`-offset cap instead of returning a cursor that fails validation on the next request.
- Deduplicates repeated collection slugs in `collections` while keeping their first-seen order so results and suggestions are not duplicated.
- Prevents concurrent content writes during search index verification from triggering unnecessary full rebuilds, and prevents concurrent verification from recreating a search index while search is being disabled.
