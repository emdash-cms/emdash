---
"emdash": patch
---

Fixes runtime-installed Registry and Marketplace plugins omitting their admin pages from `/_emdash/api/manifest` on warm Worker isolates and reporting `hasAdminPages: false` (along with empty capabilities, widgets, and hooks flags) in `/_emdash/api/admin/plugins`, so newly installed plugin pages appear immediately in the admin sidebar, sidebar settings, and Plugins Manager.
