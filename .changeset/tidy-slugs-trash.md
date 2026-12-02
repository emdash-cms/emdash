---
"@emdash-cms/admin": patch
---

Fixes saving a new entry when its automatically filled slug matches an existing entry, whether active or in the trash. Untouched new-entry slugs are now allocated by the server, which appends a numeric suffix on collision instead of returning a save error. Manually edited slugs and existing entries keep their previous behavior, and trashed entries retain their original slugs for restore.
