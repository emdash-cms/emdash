---
"emdash": patch
---

Fixes excessive database reads when listing public comments on SQLite and D1. Fetching one entry's comments could scan every approved comment on the site, making D1 rows read grow with the site's total comment count even for entries with no comments. The returned comments are unchanged. The fix takes effect after the new database migration runs, automatically in the default `auto` migration mode or through `emdash migrate`.
