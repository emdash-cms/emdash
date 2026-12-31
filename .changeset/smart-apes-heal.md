---
"emdash": patch
---

Speeds up repeated WordPress XML (WXR) imports in the admin by skipping existing posts before converting their content. With `skipExisting` enabled, a matching post now counts as skipped even if its exported content would fail to convert.
