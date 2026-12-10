---
"emdash": patch
---

Fixes native plugin admin pages and widgets failing to find the admin's Lingui and React Query providers during `astro dev`, so plugins can use `useLingui()` and `useQuery()` without adding their own providers. Site and plugin imports of `@tanstack/react-query` now use the version installed with the admin to share its query-client context, including in production builds.
