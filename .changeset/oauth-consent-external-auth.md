---
"emdash": patch
---

On sites that use an external auth provider such as Cloudflare Access, the OAuth consent page (`/_emdash/oauth/authorize`) now checks the provider on every request, as the admin and API routes do, including on sites with a non-root Astro `base`. With `syncRoles: true`, role changes from the provider apply before the page grants scopes. A request without a valid provider identity now gets a `401` instead of being identified by the EmDash session alone.
