---
"@emdash-cms/auth": patch
---

Fixes self-signup completion to use the email domain's current settings. If an administrator disables or removes the domain after a verification email is sent, completing signup now fails with `DOMAIN_NOT_ALLOWED`. If the domain's default role is lowered, the new account gets the lower role.
