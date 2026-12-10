---
"emdash": patch
---

Fixes native plugin webhook handlers failing to read `ctx.request.clone().text()` after legacy JSON input parsing. Routes without a `request` declaration retain the original body for signature verification while receiving parsed JSON in `ctx.input`. The existing 100 MiB legacy JSON body limit still applies. Preserving the original body retains an additional raw-body buffer during parsing, increasing memory use for large legacy requests. Prefer declared text/bytes input for new webhook routes to avoid that copy. Declared request body modes are unchanged.
