---
"emdash": patch
---

Fixes broken sharing and sitemap images when a completed upload's media ID is saved as `seo.image` through REST, MCP, or plugins. Saves now resolve ready media IDs to storage-key URLs. Existing published entries are not repaired automatically; resave their media ID to convert it to a URL. Pending or failed upload IDs, unknown IDs, and legacy storage keys remain unchanged. Complete an upload before saving its SEO image, or resave the ID after confirmation, so SEO never captures a temporary upload key.
