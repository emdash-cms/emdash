---
"emdash": patch
---

Fixes `getSiteSettings()` on requests that use a per-session database, such as playground and Durable Object preview sessions, so each session reads its own site settings. Previously, sessions that shared a Worker isolate could receive the title, tagline and other settings of a different session.
