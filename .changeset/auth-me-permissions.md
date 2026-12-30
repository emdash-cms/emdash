---
"@emdash-cms/auth": minor
"emdash": minor
"@emdash-cms/admin": patch
---

Adds the signed-in user's effective permissions to `GET /_emdash/api/auth/me`: `permissions` lists the names of the permissions the user holds, `customRole` is `null`, and `scopedPermissions` is `{ "collections": {} }` until custom roles and collection access arrive. `@emdash-cms/auth` exports `permissionsForRole(role)`, which returns the list for a role level. The admin and the visual editing toolbar now decide what to offer from `permissions` instead of comparing the role level. Built-in roles are offered the same pages and controls as before, except that an Editor's Settings → Sidebars no longer lists Ownership, a section the content editor never showed them.
