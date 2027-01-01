---
"@emdash-cms/admin": patch
---

Fixes internal admin links with query strings or URL fragments reloading the whole page instead of navigating client-side, including taxonomy sidebar links, breadcrumbs, and content links that carry `?locale=`.
