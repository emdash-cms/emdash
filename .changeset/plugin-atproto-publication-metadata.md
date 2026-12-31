---
"@emdash-cms/plugin-atproto": minor
---

Adds **Publication description** and **Publication icon URL** fields to the AT Protocol plugin's settings page. They are published as the `description` and `icon` of your `site.standard.publication` record, which readers and indexers show alongside the publication name.

Leaving either field empty keeps the record as it is today. The icon is re-uploaded to your PDS as a blob (square, at least 256×256, up to 1MB); if it cannot be fetched or uploaded the publication still syncs without it and a warning is logged.

To add either field to an existing publication, save the settings and then click **Sync Publication** — a save alone does not rewrite the publication record.
