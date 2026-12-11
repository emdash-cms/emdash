---
"emdash": patch
---

Fixes passkey registration, including the first admin's passkey during setup, failing when the browser reports a transport EmDash doesn't know, such as `smart-card` from Chrome on Linux with a YubiKey. Unknown transports are now ignored, as WebAuthn requires.
