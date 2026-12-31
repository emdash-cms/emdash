---
"emdash": patch
---

Fixes the public comments API with `threaded=true` stopping at 100 approved comments, so replies on later pages are included up to the existing 500-comment safety cap. Unthreaded cursor pagination remains available for larger discussions.
