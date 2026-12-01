---
"emdash": patch
---

Updates the setup and sign-in APIs on sites that sign in through an external auth provider such as Cloudflare Access. Outside `astro dev`, `POST /_emdash/api/setup/admin`, `/_emdash/api/setup/admin/verify`, and the OAuth and auth-provider sign-in routes under `/_emdash/api/auth/` now answer 400 `NOT_SUPPORTED` on those sites, because users are created by signing in through the external provider. The setup wizard never showed the passkey step in this mode, so only scripts that called these routes directly are affected. If the provider is configured with `autoProvision: false`, turn it on for the first sign-in so that the first admin can be created.
