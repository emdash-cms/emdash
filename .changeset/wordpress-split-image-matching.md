---
"emdash": patch
"@emdash-cms/admin": patch
---

Fixes WordPress imports that left inline images pointing to WordPress when the media library contained a scaled or edited copy. When you continue a split WXR import, EmDash also fills empty featured images on unchanged posts if their attachments arrive in a later file.

These fixes apply to posts imported after upgrading. For previously imported posts, select missing featured images manually in the editor.
