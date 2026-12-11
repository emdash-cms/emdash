---
"emdash": patch
---

Reduce database round trips in synchronous post-write media usage processing by reusing the write-fence activation state within the request, claiming per-entry work atomically in one statement, combining collection identity and field discovery into one `LEFT JOIN`, loading `siteOrigin` only when an absolute internal media URL candidate is present, combining incremental finalization marker and epoch updates, and skipping redundant post-delete source lookups.
