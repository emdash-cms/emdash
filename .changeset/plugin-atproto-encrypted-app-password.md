---
"@emdash-cms/plugin-atproto": patch
---

Stores the PDS app password as an encrypted plugin secret rather than plain text. The plugin now declares its settings with `appPassword` as a `secret` field, so the host encrypts it with `EMDASH_ENCRYPTION_KEY` and decrypts it on use; sites must set that key (EmDash generates and stores one during setup). An existing password written before this change is re-encrypted the next time the plugin is installed or the settings are saved, and continuing to run without `EMDASH_ENCRYPTION_KEY` makes saving settings fail with a clear error instead of storing the value unprotected.
