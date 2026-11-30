---
"emdash": patch
---

Fixes `emdash login` giving up with "Token exchange failed: [object Object]" while it waits for approval. When the token endpoint's rate limit answers with 429, for example because a second login is polling from the same IP address, the command now waits for `Retry-After` and keeps polling. Other API errors are reported with their message.
