---
"@emdash-cms/auth": patch
---

Fixes newly registered ES256 passkeys with leading-zero public key coordinates failing to sign in with `invalid_signature`.

Passkeys already stored incorrectly still fail to sign in. Using another sign-in method or an existing session, register and test a replacement before removing the affected passkey; EmDash refuses to remove the last registered passkey. If you have reached the ten-passkey limit, first remove an unused or affected entry to make room, keeping any working passkeys. See [passkey recovery guidance](https://docs.emdashcms.com/guides/authentication/#a-registered-passkey-always-fails-to-sign-in). This update alone cannot restore access if the affected passkey is your only sign-in method and you have no active session.
