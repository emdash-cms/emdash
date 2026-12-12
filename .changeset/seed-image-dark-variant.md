---
"emdash": patch
---

Fixes `emdash export-seed` and seed apply dropping an image's dark mode variant. Exported seeds now carry the variant as a `darkVariant` `$media` reference next to the image's `$media`, and applying a seed restores it with the primary image. This covers image fields, repeater image sub-fields, and image fields in blocks.
