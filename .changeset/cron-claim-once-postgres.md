---
"emdash": patch
---

Fixes scheduled tasks running twice on PostgreSQL when more than one process shares the database. Two processes that checked for due tasks at the same moment could both claim and run the same scheduled publish, cleanup, backup or plugin cron task. Each due task now runs in one process only. SQLite, libSQL and D1 are unaffected.
