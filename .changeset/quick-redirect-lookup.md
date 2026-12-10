---
"emdash": patch
---

Improves database-backed exact-match redirect lookups on Cloudflare D1 and SQLite databases without planner statistics by indexing source and enabled status together. These lookups no longer scan every enabled redirect when no rule matches.
