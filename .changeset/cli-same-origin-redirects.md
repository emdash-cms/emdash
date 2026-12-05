---
"emdash": patch
---

Updates the EmDash CLI and `EmDashClient` from `emdash/client` to follow HTTP redirects only when they stay on the same origin. A redirect to a different scheme, host, or port, or a 307 or 308 redirect for a request with a body, is no longer followed with your stored token, refresh token, or `--header` values; the command reports the redirect status instead, and `emdash login` names the origin the site redirects to.

If your site URL redirects elsewhere, for example from `http://` to `https://` or from `example.com` to `www.example.com`, pass the final URL with `--url` or `EMDASH_URL`, then run `emdash login` again for that URL.
