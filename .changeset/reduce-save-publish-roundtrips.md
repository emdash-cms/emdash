---
"emdash": patch
---

Speeds up saving, autosaving, publishing, unpublishing, and scheduling content from the admin, REST API, and MCP by making fewer sequential database round-trips per request. The improvement is most noticeable when the database is remote from the worker, such as a Cloudflare D1 primary in another region.
