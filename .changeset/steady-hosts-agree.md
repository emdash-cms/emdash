---
"emdash": patch
---

Fixes OAuth and MCP discovery documents, OAuth callback URLs, sign-in redirects, device sign-in links, and theme preview and snapshot URLs ignoring the **Site URL** in **Settings > General**. On a site without `siteUrl`, `EMDASH_SITE_URL`, or `SITE_URL`, these now use the **Site URL** when one is set, instead of the address each request was sent to.

Page metadata from `<EmDashHead>` (SEO panel URLs, the default social image, JSON-LD site identifiers) now uses the **Site URL**, then `siteUrl` or its environment variables, before a `siteUrl` passed to `createPublicPageContext()` or the request address. Previously a theme-supplied `siteUrl` came first and `siteUrl` from config was not consulted.

Sites with `siteUrl` configured, and sites with neither `siteUrl` nor a **Site URL**, see no change. Passkeys are unaffected. If your site is served on several hostnames and you set a **Site URL**, OAuth sign-in and discovery now point to that one address; clear the **Site URL** to keep each hostname self-contained.

`getPublicOrigin` from `emdash/api/route-utils` follows the same rules.
