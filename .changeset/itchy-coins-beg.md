---
"@emdash-cms/plugin-audit-log": patch
---

Fixes audit entries losing the supplied `source`, allowing content trashed through the REST API or admin (`"api"`) to be distinguished from content trashed by an MCP agent (`"mcp"`). The field is stored alongside `userId` and appears in the plugin's `history` and `recent` route responses; the admin History table does not display it.

Core content create/update requests do not yet supply a source, so their audit entries still lack source attribution. The plugin also accepts `"visual-editor"` when supplied, but core does not currently send it to an audited hook. Existing entries are not backfilled.
