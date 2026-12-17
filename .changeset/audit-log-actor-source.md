---
"@emdash-cms/plugin-audit-log": patch
---

Records how each change was made: audit-log entries now store the actor's `source` (`api`, `mcp` or `visual-editor`) next to `userId`, so a change made through MCP can be told apart from one made in the admin or through the REST API.
