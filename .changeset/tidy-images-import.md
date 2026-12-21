---
"emdash": patch
"@emdash-cms/admin": patch
---

Fixes WordPress imports storing local images without media IDs, dimensions, or low-quality image placeholders. Featured images now use local media values, and inline images retain the imported media's dimensions and placeholders so responsive image rendering can generate `srcset`. Imported media references preserve entry filenames and descriptions through later saves and technical asset edits instead of inheriting unrelated library metadata when a file is deduplicated. Entries without an explicit filename leave that field unset.

The wizard adds image metadata only to entries created by the current import that editors have not changed. When you resume an import or split an export across files, matching WordPress URLs in earlier entries still point to the downloaded files, and existing image sizes and placeholders stay intact. Upgrading alone does not repair previously imported content.
