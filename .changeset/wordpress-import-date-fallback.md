---
"emdash": patch
---

Fixes WordPress imports that skipped posts or lost their publication dates when the GMT field was invalid. `emdash import wordpress` now uses the same date order as the WXR admin importer, checking GMT first, then the RSS publication date, then the site-local date. The CLI imports scheduled posts without a usable date as drafts.
