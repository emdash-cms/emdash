---
"@emdash-cms/cloudflare": patch
---

Uses a D1 read session (`first-unconstrained` for `session: "auto"`, `first-primary` for `session: "primary-first"`) for batched cold-start init reads instead of the raw D1 binding, allowing cold Workers isolates to read init state from the nearest D1 read replica rather than routing to the primary.
