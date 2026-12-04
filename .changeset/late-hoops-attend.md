---
"@emdash-cms/plugin-forms": patch
---

Logs Turnstile configuration failures at error level when the saved secret is missing or Siteverify reports `missing-input-secret` or `invalid-input-secret`, making these failures visible to error-only monitoring. Ordinary token rejections remain warnings; a valid secret from a different widget is not identified by this check.
