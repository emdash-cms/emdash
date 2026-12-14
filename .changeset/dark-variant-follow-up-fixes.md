---
"emdash": patch
---

Fixes two gaps in dark mode variant support:

- Content saves now check the `darkVariant` of a repeater `image` sub-field against the sub-field's `validation.allowedMimeTypes`, in collection repeaters and in repeaters inside block types. A save fails with `INVALID_MIME_FOR_FIELD` when the variant is a disallowed type, a deleted media item, or an external URL without a known type. Replace or remove the dark variant to save it.
- Plugin start-up no longer throws an unnamed `TypeError` when a plugin's `portableTextBlocks` contains a `null` block or field. The `dark_action_id` check skips those entries.
