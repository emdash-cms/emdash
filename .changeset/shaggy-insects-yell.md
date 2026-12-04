---
"emdash": patch
---

Fixes successful publication of routable content with invalid slugs such as `/my-entry/` or `My Entry`. Publishing and scheduling now reject whitespace, path separators, query or fragment delimiters, control characters, and the dot segments `.` and `..`, including in staged draft slugs. Unicode slugs remain supported; non-routable collections are unchanged. Existing invalid slugs can still be saved as drafts: edit the slug to a single segment before publishing again.

Sites using hierarchical slugs such as `docs/intro` in custom catch-all routes must move the hierarchy into their collection URL pattern and keep each slug to one segment before republishing or scheduling. Update seed content too: publishing seed entries uses the same validation. Existing stored slugs and public reads are not rewritten by this release.
