---
"emdash": patch
---

Improves taxonomy-filtered collection loading when `where` also includes content-field filters, avoiding a full collection scan for selective terms. Makes the choice of driving taxonomy independent of `where` key order when estimated term sizes tie.
