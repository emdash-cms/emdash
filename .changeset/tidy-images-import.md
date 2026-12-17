---
"emdash": patch
---

Fixes WordPress imports storing local images without media IDs, dimensions, or low-quality image placeholders. Featured images now use local media values, and inline images retain the imported media's dimensions and placeholders so responsive image rendering can generate `srcset`. This applies to the import URL-rewrite step; upgrading alone does not repair previously imported content.
