---
"@emdash-cms/admin": minor
---

Adds `loadServerMessages()` to `@emdash-cms/admin/locales/server`, which loads a compact per-locale catalog containing only the strings rendered on the server (admin loading shell, visual editing toolbar, and system emails) rather than the full admin UI catalog. `loadVisualEditingToolbarLabels()` and the `@emdash-cms/admin/locales/emails` helpers now use these compact catalogs, and the build emits per-locale `server-messages.mjs` files along with a `serverLocales` map in `dist/locales-manifest.json`.
