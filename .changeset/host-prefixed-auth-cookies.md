---
"emdash": patch
"@emdash-cms/cloudflare": patch
"@emdash-cms/admin": patch
---

Fixes sign-in, setup, import, preview, and playground cookies so a sibling subdomain or a plain-HTTP response cannot set or replace them. On HTTPS these cookies now use the `__Host-` prefix, which browsers accept only with `Secure`, `Path=/`, and no `Domain`. Over HTTP, including `astro dev`, they keep their current names.

Nobody is signed out by upgrading. A browser that holds the old `astro-session` cookie keeps its session: on its next request the session moves to `__Host-astro-session` and the old cookie is deleted. This carry-over is in this release only and will be removed in the next minor release. The other cookies last an hour or less, and on HTTPS only their new names are read. A sign-in, setup, WordPress import, preview link, or playground started before the upgrade has to be started again, as if its cookie had expired.

| Cookie                                | Old name                                  | New name on HTTPS                                       |
| ------------------------------------- | ----------------------------------------- | ------------------------------------------------------- |
| Session, in a production build        | `astro-session`                           | `__Host-astro-session`                                  |
| OAuth sign-in state                   | `emdash_oauth_state_*`                    | `__Host-emdash_oauth_state_*`                           |
| Setup nonce                           | `emdash_setup_nonce`                      | `__Host-emdash_setup_nonce`                             |
| WordPress import                      | `emdash_wp_auth`, `emdash_wp_auth_state`  | `__Host-emdash_wp_auth`, `__Host-emdash_wp_auth_state`  |
| Preview (`@emdash-cms/cloudflare`)    | `emdash_preview`, `emdash_preview_params` | `__Host-emdash_preview`, `__Host-emdash_preview_params` |
| Playground (`@emdash-cms/cloudflare`) | `emdash_playground`                       | `__Host-emdash_playground`                              |

The session cookie keeps its name if your Astro config sets `session.cookie` to a name, a `domain`, a `path` other than `/`, or `secure: false`. A custom preview `cookieName` gets the prefix on HTTPS. The OAuth, setup, and WordPress import cookies now use `Path=/` on HTTPS instead of a path under `/_emdash/`. The preview params cookie is now `HttpOnly`.

#### What should I do?

Update anything that matches these cookies by name, such as a CDN cache bypass rule, a WAF rule, a reverse proxy, or a test, so it also matches the `__Host-` names.

Once a browser's session has moved, it no longer holds `astro-session`. Rolling back to an earlier release, or opting out by setting `session.cookie.name` in your Astro config, signs out every user whose session has already moved to `__Host-astro-session`.
