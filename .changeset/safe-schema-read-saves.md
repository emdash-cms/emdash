---
"emdash": patch
---

Fixes content updates publishing draft edits when a collection schema read fails. The save now returns an error without changing content or revisions, rather than bypassing draft staging and field normalization.
