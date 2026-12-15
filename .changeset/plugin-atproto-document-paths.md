---
"@emdash-cms/plugin-atproto": patch
---

Fixes syndicated `site.standard.document` records so their `path` follows the collection's URL pattern instead of the literal `/<collection>/<slug>`, and adds each document's `canonicalUrl`. Documents whose collection serves a different path — for example `posts` published at `/updates/{slug}` — previously pointed at URLs that returned 404. Records are corrected the next time an entry is re-synced or updated; re-sync the publication if you need them fixed immediately.
