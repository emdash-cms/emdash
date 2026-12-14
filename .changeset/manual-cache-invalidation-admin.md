---
"@emdash-cms/admin": minor
---

Adds a **Cache** page under **Settings** for administrators (`settings:manage`) to manually refresh cached pages after changes made outside EmDash:

- **Refresh all pages** invalidates every EmDash content, chrome, and object cache, with an opt-in checkbox (off by default) to also invalidate pages tagged `all`.
- **Refresh a path** invalidates one exact URL path (both with and without a trailing slash, without query parameters).
