---
"emdash": patch
---

Reduces the server bundle size of EmDash sites by stopping SSR builds from bundling all full admin UI locale catalogs (net reduction of about 9.2 MiB raw / 3.0 MiB gzipped in the Cloudflare demo). Server routes now load only compact server-side catalogs, `admin.locales` filters those server catalogs as well, and the admin UI loads its active full translation catalog in the browser on open instead of receiving a serialized catalog in the admin page HTML. If the admin translation catalog or plugin admin modules fail to load, the admin now shows a localized message with a reload button instead of hanging on the boot loader.
