---
"emdash": patch
"@emdash-cms/cloudflare": patch
---

Fixes framing and caching headers on responses EmDash serves, so its own pages and API cannot be framed, and a response that depends on who is signed in is not stored by a shared cache.

#### Framing under `/_emdash/`

Responses under `/_emdash/` (the admin, the API, the OAuth consent page, and plugin routes) now send `frame-ancestors 'none'` in their Content-Security-Policy and `X-Frame-Options: DENY`. This now also covers public API routes, plugin routes, and the admin under `astro dev`, which could previously be framed by the same origin or, with a route's own policy, by any origin. A `frame-ancestors` directive a route sets is replaced with `'none'`.

Media files served from `/_emdash/api/media/file/` keep the framing headers they had. Your site's own pages are unchanged: they get `X-Frame-Options: SAMEORIGIN` when they send no Content-Security-Policy, as before.

#### Content-Security-Policy on admin responses

Admin and API responses that sandbox themselves, such as plugin registry artifacts, marketplace images, and media asset downloads, now keep their own `sandbox` policy instead of having it replaced by the admin policy.

A response that sends `X-Content-Type-Options` with a value other than `nosniff` now gets `nosniff`.

#### Caching

A response is now sent with `Cache-Control: private, no-store`, without `CDN-Cache-Control` or similar shared-cache headers, when it could otherwise be stored by a shared cache and either:

- the request is signed in, through a session, an API or OAuth token, or an external auth provider; or
- EmDash sets or clears its session, sign-in, setup, preview, or playground cookie on it.

This applies to every path, including the image endpoint and media files when a response there sets one of these cookies, and to the playground and preview responses from `@emdash-cms/cloudflare`. A response that already sends an unqualified `private`, or `no-store`, keeps its own `Cache-Control`; a field-qualified `private="…"` does not count. For signed-in requests that set no EmDash cookie, the image endpoint, `/_emdash/api/media/file/`, and the OAuth consent page's versioned script keep their caching, because those bytes are the same for every visitor. Pages rendered with draft access, in edit mode or with a preview link, are sent `private, no-store` as before.

Signed-in editors and API clients are affected: their responses are no longer stored by browsers or CDNs that follow `Cache-Control`. Anonymous visitors see no change, including on pages where your site sets its own cookies.
