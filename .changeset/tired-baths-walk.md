---
"emdash": patch
---

Fixes native plugin admin pages and widgets failing to find the admin's Lingui and React Query providers during `astro dev`, so plugins can use `useLingui()` and `useQuery()` without adding their own providers. Source-shipped plugin admin modules use the admin's Query client without changing the React Query dependencies or providers used by site components, including when they share source helpers. Shared helpers are bundled separately for the site and admin in production.
