---
"@emdash-cms/admin": patch
---

Fixes the content editor leaving manually entered path-like slugs unchanged after the slug field loses focus. Blurring an edited slug now trims whitespace, removes surrounding slashes, lowercases the value, and replaces whitespace with hyphens: `/My Entry/` becomes `my-entry`. Unicode characters and internal slashes for custom catch-all routes are preserved. Focusing an existing slug without editing it does not change it. This is blur normalization, not save-time validation; API, seed, and scheduled publication behavior is unchanged.
