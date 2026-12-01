---
"emdash": patch
"@emdash-cms/admin": patch
---

Updates the OAuth consent page at `/_emdash/oauth/authorize` and the device authorization page in the admin. The Approve and Authorize buttons now respond only after the page has been visible and in focus for one second; a bar fills the button while it waits, and Deny works at once. On the consent page, the delay comes from a script served by the site at `/_emdash/oauth/authorize-guard`, and the page's `Content-Security-Policy` allows only same-origin scripts. If that script cannot run, Approve stays disabled and the page says the script is needed. A consent form opened before a different user signs in on the same browser is rejected; reload the page to get a fresh one. The consent page can no longer be displayed inside a frame, and its form is accepted only when the browser submits it from the consent page on the same site. A script that posts the consent form directly must send the site's `Origin` header. A site behind a proxy that terminates HTTPS must set `siteUrl` (or `EMDASH_SITE_URL`) to its public address, or the form is rejected as cross-origin.
