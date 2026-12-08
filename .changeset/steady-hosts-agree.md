---
"emdash": patch
---

Fixes OAuth and MCP discovery documents, OAuth callback URLs, sign-in redirects, device sign-in links, and theme preview and snapshot URLs ignoring the **Site URL** in **Settings > General**. On a site without `siteUrl`, `EMDASH_SITE_URL`, or `SITE_URL`, these now use the **Site URL** when one is set, instead of the address each request was sent to.

Page metadata from `<EmDashHead>` (SEO panel URLs, the default social image, JSON-LD site identifiers) keeps its order: a `siteUrl` passed to `createPublicPageContext()` and the **Site URL** still come first. Where it previously fell back to the address the request was sent to, it now uses `siteUrl` or its environment variables, then the **Site URL**, before that address.

Sites with neither `siteUrl` nor a **Site URL** see no change. The **Site URL** does not change passkeys, the cross-origin checks on form and API requests, or whether sign-in cookies use their HTTPS names; those follow `siteUrl` or its environment variables, otherwise the address the request was sent to. If your site is served on several hostnames and you set a **Site URL**, OAuth sign-in and discovery now point to that one address; clear the **Site URL** to keep each hostname self-contained.

`getPublicOrigin` from `emdash/api/route-utils` follows the same rules.
