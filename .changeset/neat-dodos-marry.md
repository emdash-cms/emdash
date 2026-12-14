---
"emdash": patch
---

Improves `getEmDashCollection` performance when `where` combines taxonomy and content-field filters, avoiding a full collection scan for selective terms. When several taxonomy filters have the same estimated size, the order of keys in `where` no longer changes which taxonomy is looked up first.
