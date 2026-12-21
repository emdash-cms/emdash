---
"emdash": patch
"@emdash-cms/admin": patch
---

Fixes WordPress imports storing local images without media IDs, dimensions, or low-quality image placeholders. Featured images now use local media values, and inline images retain the imported media's dimensions and placeholders so responsive image rendering can generate `srcset`. Imported media references preserve entry filenames and descriptions through later saves and technical asset edits instead of inheriting unrelated library metadata when a file is deduplicated. If an entry has no filename, the importer leaves it unset so private URL paths stay out of published filenames. Upgrading alone does not repair previously imported content.
