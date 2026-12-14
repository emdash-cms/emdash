---
"emdash": patch
---

Fixes content saves accepting media of any type in a repeater `image` sub-field that sets `validation.allowedMimeTypes`, including repeaters inside block types. A save that submits such a sub-field now checks its image, and the image's dark mode variant, against that list. It fails with `INVALID_MIME_FOR_FIELD` when either one is a disallowed type, a deleted media item, or an external URL without a known type. Replace or clear the image or its dark mode variant to save it. A stored dark mode variant stays on the image after the sub-field's `darkVariant` option is switched off, so switch it back on to remove the variant.
