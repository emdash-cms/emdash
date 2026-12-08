---
"emdash": patch
---

Fixes response headers so every response EmDash serves gets the same framing, sniffing and caching baseline, and a response that depends on who is asking is never stored by a shared cache.

#### Framing

Responses under `/_emdash/` (the admin, the API, the OAuth consent page and plugin routes) now send `Content-Security-Policy: frame-ancestors 'none'` and `X-Frame-Options: DENY`, including public API routes, plugin routes and the admin under `astro dev`, which previously allowed same-origin or any framing. Media files served from `/_emdash/api/media/file/` can still be framed by the site's own pages (`frame-ancestors 'self'`, `X-Frame-Options: SAMEORIGIN`).

The site's own pages keep `X-Frame-Options: SAMEORIGIN`. A page that sets its own `X-Frame-Options` now keeps it instead of having it replaced. A page that sets a Content-Security-Policy without `frame-ancestors` now gets `frame-ancestors 'self'` added to it. If your site relies on another origin framing its pages, set `frame-ancestors` in your policy to name that origin; a policy that already has `frame-ancestors` is left unchanged.

#### Content-Security-Policy on admin responses

Admin and API responses that sandbox themselves, such as plugin registry artifacts, marketplace images and media asset downloads, now keep their own `sandbox` policy instead of having it replaced by the admin policy.

#### Caching

A response is sent with `Cache-Control: private, no-store` whenever the request was signed in (a session, an API or OAuth token, or an external auth provider), the response sets a cookie, or the page was rendered with draft access in edit mode or preview. This applies to every content type, including feeds, sitemaps and JSON endpoints, and also removes `CDN-Cache-Control` and similar shared-cache headers from those responses. Signed-in editors' views of public pages are no longer cached by browsers or header-following CDNs; stored media served by the image endpoint keeps its long-lived caching for them.

Responses to anonymous visitors that set no cookie keep exactly the caching they had before.
