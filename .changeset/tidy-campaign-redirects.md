---
"emdash": patch
---

Fixes redirect rules dropping request query strings, preserving campaign parameters such as `utm_source` and `gclid` on short and legacy URLs. Request parameters are passed through before any destination fragment unless the destination specifies its own query string (including an empty `?`), which takes precedence without merging. To discard incoming parameters for a rule, end its destination path with `?` before any fragment. With Astro's `memoryCache()`, redirect responses opt out of route caching because its default keys omit tracking parameters. Other providers, including Cloudflare, retain redirect response caching; their cache keys (including Cloudflare zone cache-key settings) must distinguish full query strings to avoid sharing visitors' parameters. Terminal 410 and 451 responses remain unchanged.
