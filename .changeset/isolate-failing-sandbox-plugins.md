---
"@emdash-cms/sandbox-workerd": patch
---

Fixes the Node.js workerd sandbox so a sandboxed plugin that fails to start no longer stops every other sandboxed plugin from running. When the shared workerd process cannot start, the runner starts each plugin on its own to find the ones that fail, leaves those out, and starts the rest. Hooks and routes of a plugin that was left out fail with `SandboxUnavailableError`, and the server log names the plugin. The runner tries it again the next time a sandboxed plugin is installed, updated, enabled or removed, or when the server restarts.
