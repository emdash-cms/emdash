---
"@emdash-cms/plugin-forms": patch
---

Fixes form help text and error messages not being announced with their field. Each control (or the group, for radio and checkbox-group fields) now references its help text and error message with `aria-describedby`, a field showing an error gets `aria-invalid="true"` until the visitor edits it, a new submit or a successful reset clears errors from the previous attempt, and a refused submit or "Next" moves focus to the first field in error, showing its page first when the server refuses a field on another page of a multi-page form.
