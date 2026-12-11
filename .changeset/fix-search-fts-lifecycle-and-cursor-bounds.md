---
"emdash": patch
---

Fix FTS5 lifecycle and search pagination edge cases (single-statement parity count in `verifyAndRepairIndex`, disable config before dropping FTS table, deduplicated `collections`, clamped `limit`, and `nextCursor` capped at `MAX_SEARCH_OFFSET`).
