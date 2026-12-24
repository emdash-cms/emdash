---
"emdash": patch
---

Fixes the default `robots.txt` blocking search engines from fetching uploaded images and other public media. Crawlers can now access `/_emdash/api/media/file/`, while admin and other API routes remain disallowed. Custom `robots.txt` values are unchanged; if yours disallows `/_emdash/`, add `Allow: /_emdash/api/media/file/` to let search engines fetch public media.
