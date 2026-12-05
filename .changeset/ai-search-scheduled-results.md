---
"@emdash-cms/cloudflare": patch
---

Fixes Cloudflare AI Search returning scheduled content once its scheduled time passed, even if it had not been published yet. Scheduled entries now appear in search results only after they are published. If you upgrade with scheduled entries already indexed, they appear once publication re-indexes them; reindex from the AI Search settings page if a published entry is missing.
