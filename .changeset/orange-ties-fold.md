---
"emdash": patch
---

Fixes content API requests returning 500 instead of `404 COLLECTION_NOT_FOUND` for invalid collection names such as `case-studies` or `Posts`. This covers list, get, trash, authors, revision history, comparison, translation, and entry-term reads, co-editing room joins and recovery revision creation, plus content lookups used before draft updates, deletion, restore, and permanent delete. Trash lists also return 404 for well-formed collection names that do not exist.
