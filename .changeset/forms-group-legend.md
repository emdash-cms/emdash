---
"@emdash-cms/plugin-forms": patch
---

Fixes radio and checkbox-group fields having no accessible name. The field label now renders as the group's `<legend>` (still with the `ec-form-label` class) instead of a `<label>` that pointed at an element that does not exist, so screen readers announce the question together with its options.
