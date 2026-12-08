---
"emdash": patch
"@emdash-cms/cloudflare": patch
"@emdash-cms/workerd": patch
---

Updates the Cloudflare and workerd sandbox bridges to take each sandboxed plugin operation's capability requirement from one shared table. Plugins are allowed and refused exactly as before, with the same error messages, so plugin authors and site owners have nothing to change.
