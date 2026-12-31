---
"emdash": patch
---

Fixes slug errors when overlapping WordPress XML imports skip existing posts. The importer now checks the target language even when the file and import settings omit it, so a matching slug in another language no longer causes a post to be skipped.
