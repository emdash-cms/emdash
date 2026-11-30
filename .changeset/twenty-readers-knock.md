---
"emdash": patch
---

Fixes native plugin webhook handlers failing to read `ctx.request.clone().text()` after legacy JSON input parsing. Routes without a `request` declaration retain the original body for signature verification while receiving parsed JSON in `ctx.input`. Declared request body modes are unchanged. Documents declared-body webhooks as the supported path; native Response passthrough remains deferred to #5183.
