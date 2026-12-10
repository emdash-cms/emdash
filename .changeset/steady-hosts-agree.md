---
"emdash": patch
---

Fixes page metadata from `<EmDashHead>` (SEO panel URLs, the default social image, JSON-LD site identifiers) using the address the request was sent to on a site with `siteUrl`, `EMDASH_SITE_URL`, or `SITE_URL` set. The order is otherwise unchanged: a `siteUrl` passed to `createPublicPageContext()` and the **Site URL** in **Settings > General** still come first, and a site with no configured origin still falls back to the request's address.

No other URL changes. Auth, OAuth and MCP discovery, passkeys, and the cross-origin checks on form and API requests still use `siteUrl` or its environment variables, otherwise the request's address; the **Site URL** does not change them. Emails, `ctx.site.url`, sitemaps, and `robots.txt` keep their existing order.
