---
"emdash": patch
---

Reduces database work when loading dashboard content counts on large sites. On SQLite and D1, counts can use existing indexes without reading every full content row. Counts remain current on each load; this does not cache dashboard data or delay scheduled tasks.
