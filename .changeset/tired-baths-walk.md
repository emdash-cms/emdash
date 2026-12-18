---
"emdash": patch
---

Fixes native plugin admin pages and widgets with TypeScript or JSX entries served as source (such as `.tsx`) failing to find the admin's Lingui and React Query providers during `astro dev`.

Native plugin authors: source admin code using React Query v5 can share the admin's v5 client without a plugin-local provider. Plugins using another major retain their own dependency, API and provider.

Compiled `.js`, `.mjs` and `.cjs` admin entries in `node_modules` are not included in this React Query sharing fix. If they bundle or resolve a separate copy of React Query, they still need a plugin-local `QueryClientProvider`. Bundled private Lingui copies likewise still need their own `I18nProvider`.

Site components keep their own React Query dependency and provider, including when a site component and a source plugin admin page import the same source module.
