---
"@emdash-cms/plugin-atproto": patch
---

Fixes syndicated `site.standard.document` records so their `path` follows the collection's URL pattern instead of the literal `/<collection>/<slug>`, and adds each document's `canonicalUrl`. The same URL is now used for Bluesky crossposts, so their text, link facet and card no longer point at the guessed path. Documents and crossposts written before this change are corrected the next time each entry is updated or re-published with `syncOnUpdate` enabled — re-syncing the publication only rewrites the publication record, not its documents.
