---
"@emdash-cms/plugin-atproto": minor
---

Adds publication description and icon settings, written to the `site.standard.publication` record as `description` and `icon`. The lexicon has always carried both fields and the record builder accepted them, but nothing in the settings UI or storage reached them, so publications were published with only a name. The icon is set by URL and re-uploaded to the PDS as a blob (square, at least 256×256, max 1MB); a failed icon upload is logged and the publication still syncs without it. Existing publications pick both up the next time the publication is synced.
