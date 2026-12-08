---
"emdash": patch
"@emdash-cms/cloudflare": patch
"@emdash-cms/admin": patch
---

Fixes sign-in, setup, import, preview, and playground cookies so a sibling subdomain or a plain-HTTP response cannot set or replace them. On HTTPS these cookies now use the `__Host-` prefix, which browsers accept only with `Secure`, `Path=/`, and no `Domain`. Over HTTP, including `astro dev`, they keep their current names.

Nobody is signed out by upgrading. A browser that holds the old session cookie keeps its session under the new name on its next request, and a sign-in, setup, or WordPress import started before the upgrade finishes after it. The old names are read in this release only and stop being read in the next minor release.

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
