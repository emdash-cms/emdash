---
"@emdash-cms/admin": patch
---

Adds `loadMessages` to `@emdash-cms/admin/locales/server` so server code can load admin message catalogs without pulling client-only React and Kumo modules from `@emdash-cms/admin/locales`.
