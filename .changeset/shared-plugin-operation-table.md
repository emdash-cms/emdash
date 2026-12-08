---
"emdash": patch
"@emdash-cms/cloudflare": patch
"@emdash-cms/sandbox-workerd": patch
---

Updates the Cloudflare and workerd sandbox bridges to check plugin capabilities in one place. No change for plugins: the same calls are allowed or refused, with the same error messages.
