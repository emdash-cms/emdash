---
"@emdash-cms/admin": patch
---

Fixes page content jumping on phones when the General, SEO, Social Links, Backups and Plugins pages finish loading. Their headers now have their final shape from the start: the Save button shows disabled while settings load, and the Plugins header shows its description and a placeholder for the plugin count. The Redirects tab also reserves its count badge, so the 404 Errors tab no longer moves when the count arrives.
