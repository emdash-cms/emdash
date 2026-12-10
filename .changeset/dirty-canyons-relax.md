---
"emdash": patch
---

Speeds up sorted and offset-paginated `getEmDashCollection()` listings on SQLite and D1 by loading terms and bylines only for the selected page and its pagination lookahead, rather than for every sorting candidate.
