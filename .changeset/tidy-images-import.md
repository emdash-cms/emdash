---
"emdash": patch
---

Fixes WordPress imports storing local images without media IDs, dimensions, or low-quality image placeholders. Featured images now use local media values, and inline images retain the imported media's dimensions and placeholders so responsive image rendering can generate `srcset`. Imported media references preserve entry descriptions through later saves instead of inheriting unrelated library alt text or captions when a file is deduplicated. This applies to the import URL-rewrite step; upgrading alone does not repair previously imported content.
