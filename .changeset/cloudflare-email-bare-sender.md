---
"@emdash-cms/cloudflare": patch
---

Fixes `cloudflareEmail()` throwing a `TypeError` on deployed Cloudflare Workers when `from` is configured as a bare email address string or an object without a `name` (such as `from: "cms@mails.example.com"` or `from: { email: "cms@mails.example.com" }`). Such senders are now passed to the `send_email` binding as a bare string rather than `{ email }`, matching Cloudflare Email Sending's `string | { email, name }` interface.
