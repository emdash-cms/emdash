---
"emdash": patch
---

Fixes OAuth discovery to advertise `mcp:tools:<pluginId>` scopes for active plugins with enabled, consented MCP tools, so non-Admin users can authorize connectors to use those tools. Existing connectors may need to be removed and re-added so they register with the newly advertised scopes.
