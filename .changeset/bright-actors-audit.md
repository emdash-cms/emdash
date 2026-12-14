---
"emdash": patch
"@emdash-cms/plugin-audit-log": patch
---

Fixes missing user attribution in `@emdash-cms/plugin-audit-log`: `delete` (trash and permanent) and `media:upload` entries now record the `userId` of the user who made the change, like create and update entries already do. Upload attribution also covers replacing an existing media file.

Plugin hooks `content:beforeDelete`, `content:afterDelete`, `content:afterPublish`, `content:afterUnpublish`, `content:afterRestore`, `content:afterSchedule`, `content:afterUnschedule`, and `media:afterUpload` now receive an optional `event.actor` (`{ id, role, source? }`) when an authenticated user triggers the action through the REST API or MCP. Scheduled, imported, and other internal actions omit it.
