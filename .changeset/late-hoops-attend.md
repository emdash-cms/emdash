---
"@emdash-cms/plugin-forms": patch
---

Logs Turnstile server-side configuration and request failures at error level when the saved secret or HTTP capability is missing, or Siteverify reports `missing-input-secret`, `invalid-input-secret`, or `bad-request`, making these failures visible to error-only monitoring. Ordinary token rejections remain warnings; a valid secret from a different widget is not identified by this check.
