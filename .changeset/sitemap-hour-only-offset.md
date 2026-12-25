---
"emdash": patch
---

Fixes sitemap `<lastmod>` values for timestamps stored with an hour-only UTC offset, such as `2024-01-01 10:00:00.123456+00` from a PostgreSQL `CURRENT_TIMESTAMP` default. The sitemap now outputs these as W3C dates (`2024-01-01T10:00:00.123Z`) instead of the raw value, which search engines reject as an invalid date.
