---
"@emdash-cms/admin": patch
---

Fixes passkey sign-in and registration with 1Password when the server omits credential restrictions or authenticator hints, avoiding timeouts or an unexpected fallback to Chrome's passkey prompt.
