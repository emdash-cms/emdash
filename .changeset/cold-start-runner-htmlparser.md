---
"emdash": patch
---

Defers loading bundled database migrations and HTML-block parsing until they are needed, reducing Worker and SSR cold-start bundle evaluation when the database is already up to date and when content updates do not contain HTML blocks.
