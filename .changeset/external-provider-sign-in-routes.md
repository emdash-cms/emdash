---
"emdash": patch
---

Fixes external-auth sites returning `400 NOT_SUPPORTED` for their own provider's public login, callback, and sync routes when the auth provider ID matches the external auth type. Other providers' sign-in routes and built-in OAuth sign-in routes remain blocked.
