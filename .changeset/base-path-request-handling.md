---
"emdash": patch
"@emdash-cms/cloudflare": patch
---

On sites with an Astro `base`, admin and API requests under the base path, such as `/blog/_emdash/api/...`, now get the same authentication and request checks as the unprefixed paths. This includes the external auth provider, the `X-EmDash-Request` header, the admin Content-Security-Policy, the setup redirect and the write checks that run during a site transfer. Redirect rules, 404 logging and the visual editing toolbar no longer apply to these paths. This also covers a base with spaces or non-ASCII characters, such as `/my blog` or `/über`, whose requests arrive percent-encoded.

API tokens sent to paths under the base were previously ignored. They are now accepted and scope-checked as on the unprefixed paths.

In `@emdash-cms/cloudflare`, preview mode and playground mode now apply their route restrictions to paths under the base, and Hyperdrive no longer serves `_emdash` reads under the base from the cached binding.
