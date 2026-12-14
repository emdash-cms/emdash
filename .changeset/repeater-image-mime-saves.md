---
"emdash": patch
---

Fixes content saves accepting media of any type in a repeater `image` sub-field that sets `validation.allowedMimeTypes`, including repeaters inside block types. A save that submits such a sub-field now checks its image, and the image's dark mode variant, against that list. It fails with `INVALID_MIME_FOR_FIELD` when either one is a disallowed type, a deleted media item, or an external URL without a known type. Replace or clear the image or its dark mode variant to save it. If a save fails on a dark mode variant the editor no longer shows, switch the sub-field's `darkVariant` option back on to replace or remove it.
