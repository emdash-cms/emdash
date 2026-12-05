---
"emdash": patch
---

Removes `@tiptap/core` and `@emdash-cms/admin/internal/portable-text` from server bundles that do not use the Portable Text editor extensions. Server runtime code now uses core's mark-safety helper instead of importing the admin editor entry, and the TipTap identity extensions are marked pure for tree-shaking.
