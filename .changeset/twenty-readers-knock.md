---
"emdash": patch
---

Fixes native plugin webhook handlers failing to read `ctx.request.clone().text()` after legacy JSON input parsing. Native handlers without `response: "raw"` can also return a Web `Response` directly, preserving the body, status, and headers such as `Set-Cookie` instead of wrapping the response in JSON. `Cache-Control` is replaced by the route cache policy; responses carrying `Set-Cookie` always use `private, no-store`. Native and sandboxed routes declaring `response: "raw"` continue to use `pluginResponse()` and its response restrictions.
