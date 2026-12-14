---
"@emdash-cms/auth": patch
---

Adds the exported `Actor` and `PermissionResource` types, and an optional `resource` argument (`{ collection?: string }`) to `hasPermission()` and `canActOnOwn()`. Existing calls compile and return the same results; the resource does not change any decision yet.
