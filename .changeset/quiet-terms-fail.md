---
"emdash": patch
---

Fixes a refused request leaving an entry behind on Cloudflare D1. Creating an entry with a term that doesn't exist, through the content API or the `content_create` MCP tool, returned an error but still created the entry. It now creates nothing.
