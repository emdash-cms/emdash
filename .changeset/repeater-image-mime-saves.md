---
"emdash": patch
---

Fixes content saves accepting media of any type in a repeater `image` sub-field that sets `validation.allowedMimeTypes`, including repeaters inside block types. Creates and updates now reject disallowed media with `INVALID_MIME_FOR_FIELD`, as they already did for top-level and block image fields. An entry whose constrained sub-field holds disallowed media, a deleted media item, or an external URL image without a known type can't be saved or translated until an editor replaces that image.
