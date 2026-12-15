---
"@emdash-cms/plugin-atproto": minor
---

Adds a publication description to the plugin's settings, written to the `site.standard.publication` record as `description`. The lexicon has always carried the field and the record builder accepted it, but nothing in the settings UI or storage reached it, so publications were published with only a name. Existing publications pick up a description the next time the publication is synced.
