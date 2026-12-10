---
"emdash": patch
---

Fixes native plugin admin pages and widgets failing to find the admin's Lingui and React Query providers during `astro dev`, so plugins can use `useLingui()` and `useQuery()` without adding their own providers. Source-shipped plugin admin modules share the admin's Query client; independent site components keep their own React Query dependencies and providers.
