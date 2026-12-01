---
"@emdash-cms/cloudflare": patch
---

Updates the plugin bridge for sandboxed plugins on Cloudflare to declare its internal helper methods as JavaScript private (`#`) members instead of TypeScript `private`. The bridge methods that plugins call are unchanged.
