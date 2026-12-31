---
"emdash": patch
---

Fixes slug and translation errors when overlapping WordPress XML imports create the same post with **Skip existing** enabled. A matching slug in another language no longer causes the importer to skip a post in the site's default language.

If a post specifies a language that the site no longer supports, the importer now reports a locale error even when the post already exists.
