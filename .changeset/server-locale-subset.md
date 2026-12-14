---
"@emdash-cms/admin": minor
"emdash": patch
---

Reduces the server bundle size of EmDash sites by stopping SSR builds from bundling all full admin UI locale catalogs (net reduction of about 9.2 MiB raw / 3.0 MiB gzipped in the Cloudflare demo) and adds `loadServerMessages()` to `@emdash-cms/admin/locales/server` to load compact per-locale catalogs containing only server-rendered strings (admin loading shell, visual editing toolbar, and system emails).

- `loadVisualEditingToolbarLabels()` and the `@emdash-cms/admin/locales/emails` helpers now load the compact server catalogs instead of the full admin UI catalog, and `admin.locales` filters those server catalogs as well.
- The admin UI now loads its active full translation catalog in the browser on open instead of receiving a serialized catalog in the admin page HTML. If both the requested and English fallback catalogs fail to load, or plugin admin modules fail to load, the admin shows a localized message with a reload button instead of hanging on the boot loader.
