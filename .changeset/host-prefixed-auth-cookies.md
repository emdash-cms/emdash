---
"emdash": patch
"@emdash-cms/cloudflare": patch
---

Fixes sign-in, setup, preview, and playground cookies so a sibling subdomain or a plain-HTTP response cannot set or replace them. These cookies now use the `__Host-` prefix, which browsers accept only with `Secure`, `Path=/`, and no `Domain`:

| Cookie                                | Old name                                  | New name                                                | Renamed when                                                                                                 |
| ------------------------------------- | ----------------------------------------- | ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Session                               | `astro-session`                           | `__Host-astro-session`                                  | In a production build. Astro already marks this cookie `Secure` there. Under `astro dev` it keeps its name.  |
| OAuth sign-in state                   | `emdash_oauth_state_*`                    | `__Host-emdash_oauth_state_*`                           | `siteUrl`, `EMDASH_SITE_URL`, or `SITE_URL` is `https://`, or none is set and the request URL is `https://`. |
| Setup nonce                           | `emdash_setup_nonce`                      | `__Host-emdash_setup_nonce`                             | As for OAuth sign-in state.                                                                                  |
| Preview (`@emdash-cms/cloudflare`)    | `emdash_preview`, `emdash_preview_params` | `__Host-emdash_preview`, `__Host-emdash_preview_params` | The request URL is `https://`.                                                                               |
| Playground (`@emdash-cms/cloudflare`) | `emdash_playground`                       | `__Host-emdash_playground`                              | The request URL is `https://`.                                                                               |

Otherwise each cookie keeps its old name. Behind a proxy that terminates TLS, set `siteUrl` so the OAuth and setup cookies get the `__Host-` name. The WordPress import cookies (`emdash_wp_auth`, `emdash_wp_auth_state`) are unchanged.

The session cookie keeps its name if your Astro config sets `session.cookie` to a name, a `domain`, a `path` other than `/`, or `secure: false`. A custom preview `cookieName` gets the prefix too. The OAuth and setup cookies now use `Path=/` instead of a path under `/_emdash/` when renamed. The preview params cookie is now `HttpOnly`.

Nobody is signed out by upgrading. On the first request after the upgrade, a browser holding only `astro-session` gets the same session under `__Host-astro-session`, and its `astro-session` cookie is left in place. Signing out clears both. A sign-in or setup started before the upgrade finishes after it. The old names are read in this release only and stop being read in the next minor release.

#### Rolling back

If you roll back to the previous version, sessions that existed before the upgrade keep working, because the browser still holds `astro-session`. Users who first signed in after the upgrade hold only `__Host-astro-session`, which the previous version does not read, so they must sign in again.

#### What should I do?

Update anything that matches these cookies by name, such as a CDN cache bypass rule, a WAF rule, a reverse proxy, or a test, so it also matches `__Host-astro-session`, `__Host-emdash_oauth_state_*`, `__Host-emdash_setup_nonce`, `__Host-emdash_preview`, `__Host-emdash_preview_params`, and `__Host-emdash_playground`.
