---
"@emdash-cms/plugin-forms": patch
---

Fixes screen readers not announcing help text and validation errors for fields rendered by `<Form>` from `@emdash-cms/plugin-forms/ui`.

- Each control (or the group, for radio and checkbox-group fields) references its help text and error message with `aria-describedby`.
- A field showing an error gets `aria-invalid="true"` (on the radiogroup for radio fields) until the visitor edits it.
- A refused submit or "Next" moves focus to the first field in error. On a multi-page form, if the server rejects a field on another page, that page is shown first.
- A new submit, or a successful submit that resets the form, clears errors from the previous attempt.
