---
"emdash": patch
---

Fixes content saves accepting a dark mode variant of any type in a repeater `image` sub-field that sets `validation.allowedMimeTypes`, including repeaters inside block types. A save that submits such a row now checks its `darkVariant` against the same list as the image and fails with `INVALID_MIME_FOR_FIELD` when the variant is a disallowed type, a deleted media item, or an external URL without a known type. Replace or remove the dark variant to save it.
