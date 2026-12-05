---
"emdash": patch
---

Primes the per-isolate byline field-definitions cache during runtime cold-start reads, avoiding a separate serial `_emdash_byline_fields` database round trip on the first render of a cold isolate.
