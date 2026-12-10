---
"emdash": patch
---

Fixes broken images on image-heavy Node pages when the image transform queue fills up. For media served through `/_emdash/api/media/file/…`, the `/_image` endpoint streams the stored original instead of returning 503 for overflow requests, without caching it as the requested rendition. Transform concurrency limits and overload responses for remote images, `publicUrl` media, and bundled assets are unchanged.
