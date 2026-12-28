---
"emdash": patch
---

Fixes MCP `search` returning empty results when a collection's full-text search index is missing, such as after a D1 export/import. MCP search now attempts the same automatic index repair as REST search before querying.
