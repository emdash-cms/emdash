---
"@emdash-cms/admin": patch
---

Fixes saving a new entry when its automatically filled slug matches an entry in the trash. Untouched new-entry slugs are now allocated by the server, which appends a numeric suffix when needed. Manually edited slugs and existing entries keep their previous behavior, and trashed entries retain their original slugs for restore.
