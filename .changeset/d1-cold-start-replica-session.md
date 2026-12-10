---
"@emdash-cms/cloudflare": patch
"emdash": patch
---

Improves cold-start latency on Cloudflare D1 sites with read replication: new Worker isolates now read startup state from the nearest D1 read replica under `session: "auto"` instead of always routing to the primary. Under `session: "auto"`, an isolate can load plugin status, hook selections, and setup flags from a slightly lagging replica for its lifetime; use `session: "primary-first"` if startup state must come from the primary. Post-migration retries and post-seed refreshes still read from the primary.
