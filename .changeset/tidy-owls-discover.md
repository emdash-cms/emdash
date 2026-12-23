---
"emdash": patch
"@emdash-cms/cloudflare": patch
---

Fixes OAuth discovery to advertise `mcp:tools:<pluginId>` scopes for active plugins with enabled, consented MCP tools, so non-Admin users can authorize connectors to use those tools. Existing connectors may need to be removed and re-added so they register with the newly advertised scopes.

Discovery omits plugin scopes when `mcp: false` is set. Discovery responses are no longer HTTP-cacheable and omit `Server-Timing` outside `astro dev`. Cloudflare discovery requests read approval state from the primary database rather than D1 or Durable Objects SQL replicas or Hyperdrive cached bindings. Sites with plugin MCP tools incur one approval-state query per discovery request; ordinary page renders are unaffected.
