---
"@emdash-cms/plugin-forms": patch
---

Fixes screen readers announcing an English "Page 1" group before the first field of a single-page form. A single page now only gets an accessible name when it has a title; pages of a multi-page form are named as before.
