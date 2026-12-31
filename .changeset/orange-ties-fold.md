---
"emdash": patch
---

Fixes content API reads returning 500 instead of `404 COLLECTION_NOT_FOUND` for invalid collection names such as `case-studies` or `Posts`. This covers list, get, trash, authors, revision history, comparison, and translation endpoints. Trash lists also return 404 for well-formed collection names that do not exist.
