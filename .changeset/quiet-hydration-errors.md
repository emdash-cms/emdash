---
"emdash": patch
---

Fixes `getEmDashEntry()` and `getEmDashCollection()` silently returning incomplete data when byline or taxonomy term hydration fails. Unexpected database errors, including D1 overload errors, now reject the promise rather than returning a partial result. This also affects `getEntriesByTerm()` and `getEntriesByByline()`, which use these helpers. Portable Text field lookup in edit mode now propagates unexpected errors too. Missing-table fallbacks for pre-migration databases remain unchanged.

Without a caller-provided fallback, these failures now interrupt rendering rather than producing an incomplete page. If you catch them to render a fallback, opt that response out of route caching with `Astro.cache.set(false)`.
