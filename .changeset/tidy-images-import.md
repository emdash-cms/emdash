---
"emdash": patch
"@emdash-cms/admin": patch
---

Fixes new WordPress imports so unchanged entries created by the import receive local media IDs, dimensions, and low-quality placeholders, allowing responsive images to generate `srcset`. For split WXR exports, use **Continue This Split Import** on the same page. **Import Another File** starts an independent import.

Imports with URL rewrite failures report errors on completion and retain acknowledged counts and warnings. A split WXR part containing only attachments can be imported for its media without importing its menus or taxonomy terms. Upgrading does not repair previous imports or reconstruct missing cross-part featured-image associations.
