---
"emdash": patch
---

Improves first-request latency on Cloudflare D1 and Durable Object sites: pages that render bylines no longer wait for an extra database round trip after a new Worker isolate starts.
