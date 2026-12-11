---
"emdash": patch
---

Fixes content saves accepting media of any type in a repeater `image` sub-field that sets `validation.allowedMimeTypes`, including repeaters inside block types. A save that submits such a sub-field now gets the same check top-level and block image fields already get, and fails with `INVALID_MIME_FOR_FIELD` when the image is a disallowed type, a deleted media item, or an external URL without a known type. Replace or clear the image to save it.
