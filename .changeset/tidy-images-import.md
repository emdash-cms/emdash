---
"emdash": patch
"@emdash-cms/admin": patch
---

Fixes WordPress imports storing local images without media IDs, dimensions, or low-quality image placeholders. Featured images now use local media values, and inline images retain the imported media's dimensions and placeholders so responsive image rendering can generate `srcset`. Imported media references preserve entry filenames and descriptions when you save an entry, crop an image, or change its focal point instead of inheriting unrelated library metadata when a file is deduplicated. Entries without an explicit filename leave that field unset.

The wizard adds image metadata only to entries created by the current import that editors have not changed. For entries edited after import or imported in an earlier batch, the wizard updates matching WordPress URLs to point to the downloaded files while preserving existing image sizes and placeholders. Upgrading alone does not repair previously imported content.
