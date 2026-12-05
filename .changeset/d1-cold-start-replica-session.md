---
"@emdash-cms/cloudflare": patch
"emdash": patch
---

Uses a D1 read session (`first-unconstrained` for `session: "auto"`, `first-primary` for `session: "primary-first"`) for cold-start init reads so new Cloudflare Workers isolates can read init state from the nearest D1 read replica instead of always routing to the primary. Under `session: "auto"`, a cold isolate can load plugin status, hook selections, and setup flags from a slightly lagging replica for the life of the isolate; use `session: "primary-first"` if init state must come from the primary. Post-migration retries and post-seed site-info refreshes now read from the primary database singleton.
