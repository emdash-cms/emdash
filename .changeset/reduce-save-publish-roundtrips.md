---
"emdash": patch
---

Speeds up saving, autosaving, publishing, unpublishing, and scheduling content from the admin, REST API, and MCP by eliminating redundant post-write reads and repeated collection metadata queries. The reduction in sequential round-trips is most noticeable on remote databases such as a Cloudflare D1 primary.
