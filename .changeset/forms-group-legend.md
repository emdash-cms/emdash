---
"@emdash-cms/plugin-forms": patch
---

Fixes radio and checkbox-group fields having no accessible name. The field label now renders as the group's `<legend>` inside the `<fieldset>` (still with the `ec-form-label` class) instead of a `<label>` that pointed at an element that does not exist, so screen readers announce the question together with its options. If your site styles forms with its own CSS, check any selectors that target `label.ec-form-label` or expect the label before the fieldset.
