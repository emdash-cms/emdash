---
"emdash": patch
---

Fixes revision listing by content slug in MCP `revision_list` and `GET /_emdash/api/content/{collection}/{id}/revisions`. Both accept an optional `locale` to select a translated entry. An unknown entry ID or slug, or an ID from another collection, now returns `NOT_FOUND` (HTTP 404 for REST) instead of an empty history; an existing entry with no revisions still returns an empty list.
