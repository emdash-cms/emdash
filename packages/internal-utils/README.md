# `@emdash-cms/internal-utils`

Internal shared helpers for EmDash CMS packages (`emdash`, `@emdash-cms/admin`, and sibling first-party packages).

> **Not a public API.** Every export in this package is internal to EmDash and may change, move, or be removed without notice or semver guarantees. Do not depend on `@emdash-cms/internal-utils` directly from application or plugin code.

## Scope

Modules in this package are runtime-neutral, dependency-free TypeScript utilities shared between server/core code and the browser admin UI. UI components, React hooks, Lingui catalogs, TipTap/ProseMirror runtime extensions, and Yjs bindings stay in `@emdash-cms/admin` or `emdash`.
