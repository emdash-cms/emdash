---
"emdash": patch
---

Fixes native plugin admin pages and widgets failing to find the admin's Lingui and React Query providers during `astro dev`, including installed `.js` and `.mjs` admin entries.

Native plugin authors: admin code using React Query v5 now shares the admin's v5 instance even when the plugin declares a separate v5 dependency or provider. Plugin-local provider wrappers are no longer required to access the host's Query client. Plugins using another major retain their own dependency, API and provider; to use the host's Query client, migrate their admin code to v5.

Site components keep their own dependencies and providers. Source helpers shared with the host-compatible admin graph use each consumer's respective provider in development and production.
