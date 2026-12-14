---
"emdash": patch
---

Fixes OAuth discovery to advertise `mcp:tools:<pluginId>` scopes for plugins with registered MCP tools, so non-Admin users can authorize connectors to use those tools. Existing connectors may need to reconnect to request the newly advertised scopes.
