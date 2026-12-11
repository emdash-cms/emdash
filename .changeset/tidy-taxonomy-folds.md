---
"emdash": patch
---

Reduces database rows read by `getEmDashCollection()` and `getEmDashEntry()` when hydrating taxonomy terms for default-locale entries, without changing translated-term fallback behavior.
