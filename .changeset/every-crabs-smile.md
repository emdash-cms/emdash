---
"@emdash-cms/cloudflare": patch
---

Fixes Cloudflare image endpoint error logs to include the media storage key, error code, and message alongside the original error, so operators can distinguish quota and billing limits from invalid images in Workers Observability.
