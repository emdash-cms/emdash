---
"@emdash-cms/cloudflare": patch
---

Speeds up sandboxed plugin storage `putMany()` on Cloudflare D1 by writing records in batches instead of making a separate request for every record.
