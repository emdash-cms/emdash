---
"emdash": patch
---

Fixes native plugin webhook handlers failing to read `ctx.request.clone().text()` after legacy JSON input parsing. Native handlers can also return a Web `Response` directly, preserving the body, status, and headers such as `Set-Cookie` instead of wrapping the response in JSON. `Cache-Control` is replaced by the route cache policy; sandboxed routes continue to use `pluginResponse()` for raw responses.
