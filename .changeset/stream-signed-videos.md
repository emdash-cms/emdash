---
"@emdash-cms/cloudflare": patch
---

Updates the Cloudflare Stream media provider to hide videos that require signed URLs, matching how the Cloudflare Images provider treats signed-only images. These videos no longer appear in the media picker, and looking one up by ID returns nothing. Entries that already reference such a video keep their saved media value.
