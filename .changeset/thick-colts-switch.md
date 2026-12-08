---
"emdash": patch
---

Fixes revision listing by content slug in MCP `revision_list` and the REST revisions endpoint. Both accept an optional `locale` to select a translated entry and return `NOT_FOUND` for missing content rather than an empty history.
