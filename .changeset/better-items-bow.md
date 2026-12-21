---
"@emdash-cms/plugin-atproto": patch
---

Fixes cover images being skipped on the first AT Protocol sync after an access token expires by refreshing the session and retrying the upload once.
