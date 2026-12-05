---
"@emdash-cms/plugin-forms": patch
---

Fixes form file fields with an `accept` list allowing files whose declared content type is not in the list. An extension entry such as `.png` now matches only when the file name has that extension and the content type is the matching type, such as `image/png`, so `photo.png` sent as `image/jpeg` is rejected.

Some browsers send files with a different content type than the extension suggests, such as `.csv` files sent as `application/vnd.ms-excel`. If uploads that used to work are now rejected, add that content type to the field's `accept` list alongside the extension.
