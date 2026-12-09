---
"emdash": patch
---

Fixes broken sharing and sitemap images when an uploaded image's media ID is saved as `seo.image` through REST, MCP, or plugins. Saves now resolve known media IDs to storage-key URLs. Existing published entries are not repaired automatically; resave their media ID to convert it to a URL. Unknown IDs and legacy storage keys remain unchanged for compatibility.
