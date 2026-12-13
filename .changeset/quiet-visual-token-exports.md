---
"emdash": patch
---

Fixes long-running `emdash site export` attempts failing with `TRANSFER_EXPORT_CONCURRENT_WRITES` when a signed-in editor leaves the visual editing toolbar open, even though no content changes.
