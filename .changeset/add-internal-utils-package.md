---
"@emdash-cms/internal-utils": minor
"emdash": patch
"@emdash-cms/admin": patch
---

No changes to site configuration, existing content, or application imports are required. Existing `@emdash-cms/admin` subpath exports (`slugify`, `html-block`, `portable-text-table`, and `internal/*`) remain available for compatibility, while `emdash` now installs and uses the new internal `@emdash-cms/internal-utils` package automatically so core components and converters no longer depend on `@emdash-cms/admin` for runtime-neutral helpers. `@emdash-cms/internal-utils` is an internal dependency whose direct exports are not part of the public API and may change without notice.
