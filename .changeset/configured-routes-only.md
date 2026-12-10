---
"emdash": patch
---

Updates the EmDash integration to inject only the routes that apply to the site's configuration. A request to a route that is not injected gets the same response as any other unknown path: usually 404, or the sign-in requirement first where the path is under an authenticated prefix.

- Builds no longer contain the development endpoints `/_emdash/api/typegen`, `/_emdash/api/setup/dev-bypass`, `/_emdash/api/auth/dev-bypass`, `/_emdash/api/setup/dev-reset` and `/_emdash/api/dev/emails`. They now exist only under `astro dev`. In a build, a signed-in request to one now gets 404 instead of 403.
- Sites that set `auth` (for example Cloudflare Access) no longer have `/_emdash/api/setup/admin` and `/_emdash/api/setup/admin/verify` in their builds. Those sites create the first admin when the provider signs someone in, and both routes already answered `NOT_SUPPORTED`.
- Sites that do not set `marketplace` no longer have the deprecated marketplace browse, detail, icon, install and theme endpoints under `/_emdash/api/admin/plugins/marketplace` and `/_emdash/api/admin/themes/marketplace`. A signed-in request to one now gets 404 instead of `MARKETPLACE_NOT_CONFIGURED`. Updating and uninstalling installed plugins is unchanged.
- Once a server process has seen that setup is complete, which happens on the first admin page load or setup status check, `POST /_emdash/api/setup`, `/_emdash/api/setup/admin` and `/_emdash/api/setup/admin/verify` answer 404 instead of an "already complete" error. `/_emdash/api/setup/status` still answers. If setup is marked complete but the site has no users, the admin step stays available so the wizard can create one, and the routes reopen if a later check finds setup incomplete.

Two development checks now also require `astro dev`, not only `import.meta.env.DEV`: the setup wizard's use of the loopback request origin as the site URL, and the registry artifact proxy's acceptance of `http://localhost` artifact URLs. On Node.js, a build made with `NODE_ENV` other than `production` now needs `siteUrl` in the integration config, or the `EMDASH_SITE_URL` or `SITE_URL` environment variable, to run setup. On Cloudflare Workers, setup still uses the request's HTTPS origin when none of these is set.

If a script or test calls one of the development endpoints, run it against `astro dev`. If you still have plugins installed from the legacy marketplace, keep `marketplace` set until you replace or uninstall them.
