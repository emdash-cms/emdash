---
"@emdash-cms/admin": patch
---

Fixes the confirm button in confirmation dialogs resizing when you confirm. The button now keeps the width of its longer label, so it stays in place while the label changes to its pending text, such as "Deleting...". A label too long for a narrow dialog now ends in an ellipsis instead of running past the dialog's edge.
