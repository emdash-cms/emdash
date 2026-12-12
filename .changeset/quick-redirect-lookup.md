---
"emdash": patch
---

Adds a redirects index on source and enabled status through migration 102. This reduces rows read by redirect loop checks when saving enabled redirects on D1 and SQLite without planner statistics, and improves database-backed exact-match lookups. Built-in request-time redirect matching is unchanged: it uses cached published artifacts rather than these lookups.
