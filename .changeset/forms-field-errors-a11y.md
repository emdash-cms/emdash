---
"@emdash-cms/plugin-forms": patch
---

Fixes form help text and error messages not being announced with their field. Each control (or the group, for radio and checkbox-group fields) now references its help text and error message with `aria-describedby`, a field showing an error gets `aria-invalid="true"` until the visitor edits it, and a refused submit or "Next" moves focus to the first field in error.
