---
"emdash": patch
---

Fixes duplicate cron task execution when multiple processes share a PostgreSQL database and try to claim the same due tasks concurrently.
