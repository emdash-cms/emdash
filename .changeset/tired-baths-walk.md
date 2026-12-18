---
"emdash": patch
---

Fixes native plugin admin pages and widgets with TypeScript or JSX entries served as source (such as `.tsx`) failing to find the admin's Lingui and React Query providers during `astro dev`.

Native plugin authors: source admin code using React Query v5 can share the admin's v5 client without a plugin-local provider. Plugins using another major retain their own dependency, API and provider. Compiled admin entries under `node_modules` keep Vite's existing optimization behavior.

Site components keep their own React Query dependency and provider, including when a site component and a source plugin admin page import the same source module.
