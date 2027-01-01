---
"emdash": patch
"@emdash-cms/internal-utils": patch
"@emdash-cms/admin": patch
---

Fixes partial publisher identity updates so omitted fields and profile links are preserved. Invalid Mastodon instance handles are rejected, and current-user profile-link read failures no longer appear as an empty saved list. The SEO settings page now describes publisher identity and JSON-LD behavior accurately.
