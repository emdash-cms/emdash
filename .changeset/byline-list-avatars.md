---
"emdash": patch
---

Adds avatar image details to `GET /_emdash/api/admin/bylines`. Each byline in the list now includes its avatar's storage key, alt text, blurhash and dominant color, so an API client can show every avatar without a request per byline.
