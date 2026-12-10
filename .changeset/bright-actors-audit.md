---
"emdash": patch
"@emdash-cms/plugin-audit-log": patch
---

Adds optional actor attribution to content delete, content state-change, and media upload hook events. Authenticated actions include the acting user's ID, role, and optional source; internal and system actions omit the actor. The audit log records this attribution for delete and media upload entries.
