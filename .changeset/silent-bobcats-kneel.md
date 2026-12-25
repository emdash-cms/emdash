---
"@emdash-cms/auth": patch
---

Fixes newly registered ES256 passkeys with leading-zero public key coordinates failing to sign in with `invalid_signature`.

Passkeys already stored incorrectly still fail to sign in. Use another sign-in method or an existing session to remove and register affected passkeys again. This update alone cannot restore account access if the affected passkey is the only sign-in method.
