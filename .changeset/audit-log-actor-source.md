---
"@emdash-cms/plugin-audit-log": patch
"emdash": patch
---

Records how each change was made: audit-log entries now store the actor's `source` (`api`, `mcp` or `visual-editor`) next to `userId`, so a change made through MCP can be told apart from one made in the admin or through the REST API. The REST content routes for create, update, publish, unpublish, schedule and discard-draft (and the content update, through the shared save) now pass `source: "api"` on `event.actor`, as delete, restore and unschedule already did, and MCP `content_create` and `content_update` pass `source: "mcp"` like the other MCP tools.
