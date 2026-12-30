---
title: Custom roles and collection-scoped permissions
type: rfc
status: accepted
authors:
  - Daniel Mueller (@danielmlr)
champion: Daniel Mueller (@danielmlr)
sponsor: Matt Kane (@ascorbic)
discussions:
  - https://github.com/emdash-cms/emdash/discussions/3717
initiative: https://github.com/emdash-cms/emdash/issues/5547
created: 2026-10-12
---

# Custom roles and collection-scoped permissions

## Summary

A site can define its own roles from the existing permissions, give a user a role in chosen collections, and limit a role's view of drafts to the entries it owns. A role holds only permission names; a role assignment names the collection, so one Publisher role serves Jobs for one person and Events for another. Every user keeps one base role, whose level older code reads as today. The five built-in roles and their levels stay as they are, and no permission is renamed. Loading a user's base role and role assignments adds no query, and the built-in roles keep the access they have today, except that a Contributor can also discard, restore, duplicate and translate their own drafts.

The work has four phases:

1. **One authorization path.** Every role check in REST routes, MCP tools and the admin goes through the permission map, and the admin receives the signed-in user's effective permissions instead of deriving them from the role number. This phase changes no data model and is useful without the others.
2. **Roles as data.** A roles table, role assignments that give a user a role in one collection, collection access on invites and allowed signup domains, and an API, a CLI command and a seed section for roles.
3. **Role editor.** A Roles page in the admin with a permission matrix, and collection access on the user, invite and allowed-domain screens.
4. **Own drafts only.** A permission that shows a role the drafts, revisions and trashed entries it owns, and no one else's.

[#824](https://github.com/emdash-cms/emdash/discussions/824) asks for "user A can edit posts in collection X but not Y". This RFC answers that request and replaces the per-collection `min_role` I proposed in a comment there.

## Problem and user case

### The admin and the server decide separately

`packages/auth/src/rbac.ts` maps 51 permission names to a minimum role level, and a check is `user.role >= Permissions[permission]`. `AGENTS.md` states that authorization is permission-based and that this map is authoritative. Most REST routes follow that rule. Four areas compare the role number instead:

- **User management.** The routes for users, invites, allowed signup domains, API tokens and OAuth clients compare the caller's role to `Role.ADMIN`, in 19 checks across 12 route files. Six permissions in the map are never checked by core, among them `users:invite`. `users:read` decides only whether the dashboard includes the user count, and `users:manage` is checked in one settings route.
- **MCP.** The MCP server calls `requireRole` with a role level at 53 call sites, next to the permission names that the matching REST routes use. The two can drift apart, and [#3433](https://github.com/emdash-cms/emdash/pull/3433) fixed one such case in `content_duplicate`.
- **Visual editing.** The middleware that enables edit mode on site pages compares `user.role >= 30`, and the toolbar script makes the same comparison on the role number from `/auth/me`.
- **Admin.** `GET /_emdash/api/auth/me` returns the role number and no permissions, and the admin package does not depend on `@emdash-cms/auth`. The admin declares 27 numeric role constants in 15 files and decides what to show by comparing against them.

Open reports follow from that split:

- [#1132](https://github.com/emdash-cms/emdash/discussions/1132): a Subscriber sees the collections, plugin pages, settings pages and delete buttons, and the API then rejects the actions.
- [#3034](https://github.com/emdash-cms/emdash/discussions/3034): plugin pages are listed for every role, while a plugin route without a `permission` requires `plugins:manage`. [#3033](https://github.com/emdash-cms/emdash/issues/3033) reported this for the forms plugin, which has since named a permission on its read routes.
- The entry editor loads the users list for the author picker when the role is Editor or higher, and `GET /_emdash/api/admin/users` refuses everyone below Admin.

The Contributor role showed the same split: a Contributor could create an entry (201) and was refused on the next save (403), because the map grants `content:create` from Contributor and `content:edit_own` from Author. [#4133](https://github.com/emdash-cms/emdash/pull/4133) closed that gap with a new `content:edit_own_drafts` permission at Contributor; the admin still learns about it only through the role number.

### Five levels cannot express the requests

Each level holds every permission of the levels below it, and every content permission applies to every collection. Three kinds of request fall outside that:

- **A permission without the rest of its level.** [#2332](https://github.com/emdash-cms/emdash/issues/2332) asks for a Subscriber who can also edit byline information, and names custom roles as one way to get there.
- **A permission for some collections only.** #824 asks for users who can edit one collection and not another. [#2317](https://github.com/emdash-cms/emdash/discussions/2317) describes a site with more than twenty collections and a role for external users, and patches the sidebar to simplify the view for that role.
- **Only one's own drafts.** A role for external users, such as the one in #2317, may need to see only the entries it created. A role that reads drafts reads every draft, revision and trashed entry in the collection.

For a person who should edit only the job postings, the built-in roles offer two answers: a role that can edit every collection, or a second site.

## Example

A site has `posts`, `pages` and `jobs` collections. One person maintains the job postings and should edit and publish entries in `jobs` and nothing else. The seed file declares two roles: Staff, a base role for people who work in the admin without reading content, and Publisher, which holds the content permissions an assignment applies to one collection:

```json title=".emdash/seed.json"
{
	"version": "1",
	"roles": [
		{
			"slug": "staff",
			"label": "Staff",
			"permissions": ["media:read", "media:upload", "taxonomies:read"]
		},
		{
			"slug": "publisher",
			"label": "Publisher",
			"permissions": [
				"content:read",
				"content:read_drafts",
				"content:create",
				"content:edit_any",
				"content:delete_any",
				"content:publish_any"
			]
		}
	]
}
```

An Admin invites Sam with Staff as the base role and Publisher on Jobs, in one step. Accepting the invite creates Sam's account with both. A colleague who maintains `pages` can get the same Publisher role on Pages without a second role. Sam gets these results:

| Request                                         | Result  |
| ----------------------------------------------- | ------- |
| `POST /_emdash/api/content/jobs`                | 201     |
| `POST /_emdash/api/content/jobs/{id}/publish`   | 200     |
| `GET /_emdash/api/content/posts`                | 403     |
| `PUT /_emdash/api/content/posts/{id}`           | 403     |
| MCP `content_update` with `collection: "posts"` | refused |
| `POST /_emdash/api/menus`                       | 403     |

With the built-in Subscriber as the base role instead of Staff, Sam could also read published entries in `posts` and `pages`. The admin sidebar lists Jobs as the only collection for Sam. `GET /_emdash/api/auth/me` returns the effective permissions:

```json
{
	"id": "01JZ3W9Q0V5T8K2M4N6P7R8S9T",
	"email": "sam@example.com",
	"name": "Sam",
	"role": 10,
	"customRole": {
		"id": "01JZ3WB4Y2D6F8H0J2K4M6N8P0",
		"slug": "staff",
		"label": "Staff"
	},
	"permissions": ["media:read", "media:upload", "taxonomies:read"],
	"scopedPermissions": {
		"collections": {
			"jobs": [
				"content:read",
				"content:read_drafts",
				"content:read_own_drafts",
				"content:create",
				"content:edit_own",
				"content:edit_own_drafts",
				"content:edit_any",
				"content:delete_own",
				"content:delete_any",
				"content:publish_own",
				"content:publish_any"
			]
		}
	},
	"avatarUrl": null,
	"isFirstLogin": false
}
```

`role` holds the compatibility level of the base role, described under [Compatibility level](#compatibility-level); the Publisher assignment does not change it. The `_own` permissions in `scopedPermissions.collections` come from the rule that an `_any` permission includes its `_own` counterpart, `content:edit_own_drafts` from the rule that `content:edit_own` includes it, and `content:read_own_drafts` from the rule that `content:read_drafts` includes it.

The request in #2332 becomes a custom base role with the ten Subscriber permissions and `bylines:manage`.

## Goals

- A site can define a role that holds a chosen subset of the existing permissions.
- An Admin can give a user a role in chosen collections. The user is refused in all other collections, identically through REST, MCP and the admin. One role can be assigned in any number of collections.
- An invite and an allowed-domain default can carry collection access, so a person has the access the Admin picked from the first sign-in.
- A role can read the drafts, revisions and trashed entries it owns without reading anyone else's.
- The admin decides what to show from the permissions the server sent. It holds no role thresholds of its own.
- REST and MCP evaluate the same permission for the same operation.
- An anonymous request loads no role and issues no additional query. An authenticated request issues no additional query for its base role and role assignments, whether the base role is built-in or custom, apart from one owner lookup on some single-entry routes for a role limited to its own drafts ([Own drafts only](#own-drafts-only)).
- The five built-in roles keep every permission they hold today. The roles from Contributor up gain only `content:read_own_drafts`, which their `content:read_drafts` already covers.
- Installed plugins, issued tokens and configured identity-provider mappings keep working unchanged.
- Every schema change is additive, and a version deployed before the change keeps working against the expanded schema.

## Non-goals

- **Public member accounts.** Reader, commenter and paying-subscriber accounts, open signup and paywalls belong to [#590](https://github.com/emdash-cms/emdash/discussions/590), [#1315](https://github.com/emdash-cms/emdash/discussions/1315) and [#1467](https://github.com/emdash-cms/emdash/discussions/1467). This RFC covers the people who work in the admin.
- **Multi-tenancy and organizations.** Site isolation and organization-scoped content belong to [#139](https://github.com/emdash-cms/emdash/discussions/139) and [#3079](https://github.com/emdash-cms/emdash/discussions/3079).
- **Field-level permissions.** [Security and privacy](#security-and-privacy) explains why.
- **Row-level rules beyond own and any.** No filter language and no policy documents.
- **User groups and entry assignments.** Groups of users, assignments to groups and assignments on single entries belong to [User groups and resource-scoped roles](https://github.com/emdash-cms/emdash/pull/5085), which extends this RFC's assignments table. Limiting someone to one menu or taxonomy and restricting who may read published entries are later layers. A user keeps one base role here. This RFC keeps the ownership test as an input to the check and routes every single-entry check and list filter through entry-level helpers ([Check](#check), [Own drafts only](#own-drafts-only)), so those layers extend the helpers without changing roles or routes.
- **Locale scope.** An assignment names a collection, not a locale, so a translator who may edit only the Spanish rows of a collection needs a later proposal. That role also needs a different translation check, because creating a translation requires edit access to the source entry. Such a proposal can add a scope type, which older code ignores, so the assignment denies there instead of widening to the whole collection ([Check](#check)).
- **Plugin-defined permissions.** Core owns the set of permission names. A plugin route keeps naming a core permission ([#1587](https://github.com/emdash-cms/emdash/discussions/1587)).
- **Approval workflows.** A role without a publish permission cannot publish, which the existing permissions already express.
- **Changing the built-in roles.** They cannot be edited or removed, because every user keeps one of their five levels in `users.role`, which rollback, `minRole` and plugins read as that role's permissions ([Compatibility level](#compatibility-level)), and the last-admin guard counts users with the built-in Admin role. A built-in role other than Admin can be assigned in a collection. A later setting could hide a built-in role a site doesn't use from the role pickers without changing its permissions. No permission is renamed.
- **Deny rules.** Roles and assignments only grant.

## Detailed design

### Terms

| Term                | Meaning                                                                                                                                                                                                                      |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Permission          | A name from the map in `rbac.ts`, such as `content:edit_own`. Core owns the set.                                                                                                                                             |
| Role                | A named set of permissions. The five built-in roles are defined by the map. A custom role is a row in `_emdash_roles`.                                                                                                       |
| Base role           | The user's one site-wide role: a built-in role, or the custom role in `users.role_id`. Its permissions apply in every collection.                                                                                            |
| Role assignment     | A row in `_emdash_role_assignments` that gives a user a role, built-in or custom, in one collection.                                                                                                                         |
| Collection-eligible | A permission that a collection assignment activates: every `content:*` permission, and `editorial:*` once it exists.                                                                                                         |
| Actor               | The principal a check is about: a signed-in user with the base role and the user's role assignments, possibly calling through an API token or for a plugin. Every check receives an actor; [Check](#check) defines the type. |

### Check

`@emdash-cms/auth` exports the actor and the resource as types, and the existing helpers decide for an actor, with an optional resource:

```ts
export interface PermissionResource {
	collection?: string;
}

export interface ActorRole {
	id: string;
	permissions: readonly Permission[];
}

export interface ActorAssignment {
	collection: string;
	role: RoleLevel | ActorRole;
}

export interface Actor {
	id: string;
	role: RoleLevel;
	customRole?: ActorRole | null;
	assignments?: readonly ActorAssignment[];
	tokenScopes?: readonly string[];
	pluginId?: string;
}

hasPermission(actor: (Partial<Actor> & Pick<Actor, "role">) | null | undefined, permission: Permission, resource?: PermissionResource): boolean
canActOnOwn(actor: Actor | null | undefined, ownerId: string, own: Permission, any: Permission, resource?: PermissionResource): boolean
```

- `id` is the user's id, and `role` is the base role's [compatibility level](#compatibility-level).
- `customRole` is the custom base role with its parsed permissions, or `null` for a built-in base role. `assignments` lists the user's role assignments, each with its collection and either a built-in level or a custom role. The user lookup sets both on every actor it builds ([Loading the role](#loading-the-role)).
- An actor without `customRole` is decided by `role` alone, like code that reads the level, and an actor without `assignments` holds none. A hand-built actor therefore never gains an assignment, but for a user whose custom base role is narrower than its level it can pass a check the role fails. Core passes the actor from the user lookup, never one built from `users.role`.
- `tokenScopes` holds the scopes of the API token the request uses, and `pluginId` the plugin a route or hook runs for. The checks in this RFC read neither; scopes are checked as [Tokens](#tokens) describes.
- The types and the resource argument shipped ahead of phase 1 in #5390, with no change in behavior. `customRole` and `assignments` arrive in phase 2.
- A missing actor is a denial.
- The base role decides first, with or without a collection. For a built-in base role, the answer is `actor.role >= Permissions[permission]`, as today. For a custom base role, the answer is whether the role holds the permission.
- Otherwise a role assignment satisfies the check when the check names its collection in `resource.collection`, the permission is collection-eligible, and the assigned role holds it. An assigned built-in role holds the permissions the map gives its level. A check that names no collection is decided by the base role alone.
- A role that holds an `_any` permission also holds the matching `_own` permission, for content and media; `content:edit_own` includes `content:edit_own_drafts`, `content:read_drafts` includes `content:read_own_drafts`, and a `manage` permission includes the matching `read` permission (taxonomies, menus, bylines, widgets, sections, redirects and search; `comments:moderate` includes `comments:read`). Inclusions chain, and they apply before an assignment's eligibility filter. The built-in ladder gives every role these pairs; a custom role gets them from this rule.
- Ownership stays a separate helper with its rules, including the rule that an empty owner id matches nobody. A co-owner model can widen who counts as an owner there without touching roles.
- An unknown role reference yields no permissions. Unknown permission names in a stored role are dropped when the role is read. An assignment whose subject type or scope type the reader does not know yields no permissions, so a restriction added by a later release, such as a locale scope, denies on older code instead of widening to the whole collection.

`requirePerm`, `requireOwnerPerm`, `requireAnyPerm`, `entryEditAccess` and `requireEntryEditPerm` in core gain the same optional resource. Helpers for navigation and cross-collection reads answer "in which collections does the actor hold this permission", with `null` meaning all. The MCP server's internal `requireRole` helper is removed.

The resource stays an object in every helper, in core and in the admin's `useCan`, so a later scope, such as a menu, a taxonomy or a group of entries, adds a field instead of changing each signature. A route or MCP tool that checks one entry calls a helper that takes the entry, not `canActOnOwn` or `requireOwnerPerm` with a bare owner id. Phase 2 adds `requireEntryPerm(actor, entry, own, any, { collection })`, and the content routes and MCP tools that check an entry's `authorId` with `requireOwnerPerm` or `canActOnOwn` today move to it. These entry-level helpers, `requireEntryPerm`, `entryEditAccess`, `requireEntryEditPerm` and the [read policy](#own-drafts-only), are where a later entry rule plugs in, and no route changes with it. Media routes keep `requireOwnerPerm`, because media has no collection scope.

### Data model

`_emdash_roles` holds the custom roles:

| Column        | Type               | Notes                                                                             |
| ------------- | ------------------ | --------------------------------------------------------------------------------- |
| `id`          | `text` primary key | ULID                                                                              |
| `slug`        | `text` unique      | `/^[a-z][a-z0-9_-]*$/`, at most 63 characters, not one of the five built-in slugs |
| `label`       | `text`             | Display name                                                                      |
| `description` | `text` nullable    |                                                                                   |
| `permissions` | `text` (JSON)      | Array of permission names                                                         |
| `created_at`  | `text`             | `currentTimestamp(db)` default                                                    |
| `updated_at`  | `text`             | `currentTimestamp(db)` default                                                    |

`_emdash_role_assignments` gives a user a role in a collection. It has every column that [User groups and resource-scoped roles](https://github.com/emdash-cms/emdash/pull/5085) needs for groups and entry assignments, so that proposal adds rows and no columns:

| Column          | Type               | Notes                                                                |
| --------------- | ------------------ | -------------------------------------------------------------------- |
| `id`            | `text` primary key | ULID                                                                 |
| `subject_type`  | `text`             | `'user'` in this RFC                                                 |
| `subject_id`    | `text`             | User id                                                              |
| `role_id`       | `text` nullable    | Foreign key to `_emdash_roles.id`, `ON DELETE RESTRICT`              |
| `built_in_role` | `integer` nullable | `10`, `20`, `30` or `40`; the built-in Admin role cannot be assigned |
| `scope_type`    | `text`             | `'collection'` in this RFC                                           |
| `scope_id`      | `text`             | Collection slug                                                      |
| `created_by`    | `text` nullable    | User id of the Admin who created the assignment                      |
| `created_at`    | `text`             | `currentTimestamp(db)` default                                       |

A check constraint requires exactly one of `role_id` and `built_in_role`. Two partial unique indexes on `(subject_type, subject_id, scope_type, scope_id)` with `role_id` or with `built_in_role` prevent duplicate assignments, and lookup indexes cover `(subject_type, subject_id)`, `(scope_type, scope_id)` and `role_id`. Deleting a user removes the user's assignments, and deleting a collection removes the assignments in it.

`_emdash_invite_assignments` and `_emdash_allowed_domain_assignments` hold the collection access that an invite or an allowed-domain default carries. Each row is a role, custom or built-in, and a collection: `token_hash` (foreign key to `auth_tokens.hash`, `ON DELETE CASCADE`) or `domain` (foreign key to `allowed_domains.domain`, `ON DELETE CASCADE`), the `role_id` and `built_in_role` columns with the same constraint, and `collection`, with a unique index per invite or domain, collection and role. They have the shape of the group tables in #5085, so an invite can later carry groups and direct assignments side by side. Deleting a collection removes its rows here too.

Three existing tables gain a nullable reference to `_emdash_roles.id`, each with a foreign key and an index:

| Table             | New column        | Meaning                                                                |
| ----------------- | ----------------- | ---------------------------------------------------------------------- |
| `users`           | `role_id`         | The user's custom base role. `NULL` means the built-in role in `role`. |
| `auth_tokens`     | `role_id`         | The custom base role an invite assigns.                                |
| `allowed_domains` | `default_role_id` | The custom base role a self-signup from that domain receives.          |

When a reference is set, the level column next to it (`users.role`, `auth_tokens.role`, `allowed_domains.default_role`) holds the role's compatibility level. One function derives the level from the role row. Every write that sets a reference, and every role update, rewrites the affected levels atomically, so code that does not know custom roles reads a valid level. The role row stores no level of its own, and role assignments never touch a level.

### Loading the role

The user lookups in the Kysely auth adapter (`getUserById`, which the auth middleware runs on every request with a session or token, `getUserByEmail`, which it runs under Cloudflare Access, and `getUserWithDetails` and `getUsers`) gain a `LEFT JOIN _emdash_roles ON users.role_id = _emdash_roles.id` and a scalar subquery in the select list that returns the user's assignments as one JSON array:

```sql
(
  SELECT json_group_array(json_object(
    'collection', a.scope_id,
    'builtInRole', a.built_in_role,
    'permissions', r.permissions
  ))
  FROM _emdash_role_assignments a
  LEFT JOIN _emdash_roles r ON r.id = a.role_id
  WHERE a.subject_type = 'user' AND a.subject_id = users.id
    AND a.scope_type = 'collection'
) AS role_assignments
```

The base role and the assignments arrive with the user row in the same query, before the route runs, so the checks stay synchronous. For a built-in role, as the base role or in an assignment, the check reads the map. A custom role's permissions stay the stored text, which the adapter parses like the base role's, so a role with invalid JSON yields no permissions instead of failing the lookup. For a user without assignments, the subquery finds no entry in the `(subject_type, subject_id)` index and returns no assignments. PostgreSQL builds the same array with `json_agg` and `json_build_object`, and one function in `dialect-helpers.ts` holds both forms. The `WHERE` clause reads only the subject and scope types this release knows, so an assignment written by a newer release yields nothing ([Failure handling](#failure-handling)). Anonymous requests run no user lookup and therefore load no role. #5085 extends the subquery to the user's groups.

Code that authorizes a stored user id outside a request reads the user and the user's assignments through the same lookups. A [co-editing](real-time-co-editing.md) room does this when it saves as one of its editors, and the runtime does it when it restores a recovery revision.

The join and the subquery require the migration. The runtime's `auto` mode applies it, and `check` mode answers 503 before serving a request while it is pending. A `manual` deployment can serve the new build before the migration has run. For that window, the adapter catches the error for a missing `_emdash_roles` or `_emdash_role_assignments` table or a missing `role_id` column, falls back to the plain `users` select and retries the join a minute later. Until the migration runs, every user acts with the built-in role in `users.role`, instead of every sign-in failing. The fallback costs nothing once the tables exist.

An edited role or a changed assignment applies on the user's next request, because both are read with the user every time. The admin caches `/auth/me` for five minutes and fetches it again when its window regains focus, so another open admin session shows its old navigation until one of the two happens.

### Compatibility level

Code that reads the integer keeps working: third-party plugins, `minRole` on plugin panels and list columns, and a version deployed before the migration. `users.role` holds the level of the user's base role. A role assignment never changes it: a user whose base role is Staff and who holds Editor on Jobs keeps Staff's level. For a custom base role, the level is the highest built-in level whose permissions the role holds. A role that contains no built-in role gets 10 (Subscriber), because `toRoleLevel` accepts only the five values.

| Custom base role                          | Compatibility level |
| ----------------------------------------- | ------------------- |
| Editor permissions without `menus:manage` | 30 (Author)         |
| `byline-editor` from the example          | 10 (Subscriber)     |
| `staff` from the example                  | 10 (Subscriber)     |

Code that reads only the integer never grants more than the base role holds, with two exceptions:

- A base role narrower than Subscriber, such as `staff`, appears to that code as a Subscriber, which can read published content in every collection. A custom role does not have to contain the Subscriber permissions.
- When a release adds a permission at or below a role's stored level, the role does not hold it, but code that reads only the level assumes it does. The role's next update recomputes the stored level; the release does not.

Authorization checks in core read the roles and assignments, so both exceptions reach only code that compares the level itself: third-party plugins, and `minRole` on trusted plugin panels and list columns. That code also never sees what an assignment adds. [Alternatives](#alternatives) explains why custom roles are not required to contain the Subscriber permissions and why a release does not recompute the level.

### Effective permissions in the admin

`/auth/me` gains three fields for every user, built-in base roles included:

| Field               | Type                                                  | Content                                                                                                                                 |
| ------------------- | ----------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `customRole`        | `{ id: string; slug: string; label: string } \| null` | The custom base role, or `null` for a built-in base role                                                                                |
| `permissions`       | `string[]`                                            | The base role's permissions, with the permissions they include added; for a built-in base role, every permission it holds               |
| `scopedPermissions` | `{ collections: Record<string, string[]> }`           | Per collection slug, the permissions the user's assignments activate there, with the same addition; `{ "collections": {} }` without any |

`role` stays and holds the level. #5085 adds `entryCollections` to `scopedPermissions`. The admin gets `can(user, permission, { collection })` and `useCan()`, which binds that check to the signed-in user so one hook call serves a whole list such as the sidebar's. They read these fields and replace the numeric comparisons in the sidebar, the command palette, route guards and action buttons. A [personal sidebar layout](customizable-admin-sidebars.md) arranges only the entries these checks leave. A route guard that fails shows an access-denied state, as the comments and byline schema pages do today, instead of a blank screen. The server stays the security boundary: the payload only keeps the admin from offering what the server refuses.

### Content routes, lists and MCP

Content routes take the collection from the URL. The revision routes and bulk tagging have no collection in the URL and take it from the loaded revision or from each item. Collection scope needs no row filter: a list request for a collection the actor may not read is refused before the query runs.

Every content route checks that the actor holds some content permission in the URL's collection, from the base role or an assignment, before it loads the entry. Without that check, a user could tell a missing entry (404) from an existing one they may not touch (403) in a collection they cannot reach. Every built-in role passes it.

Reads that cross collections apply the scope per collection:

- The dashboard, the calendar, draft search in REST and search in MCP drop collections the actor may not read from the query. An empty result short-circuits, because the search layer treats an empty collection list as all collections. The dashboard shows drafts and policy rejections only in collections where the actor holds `content:read_drafts`.
- Reference routes return rows from the other side of the relation, so they check read and draft access on that collection, not on the URL's.
- Reference fields that point into another collection resolve on the entry read with the actor's `content:read` and `content:read_drafts` in the target collection, and resolve to an empty list when the actor cannot read it. A write that selects or keeps a reference is refused unless the actor holds `content:read` in the target collection.
- Revision routes answer 404, not 403, for a revision in a collection whose drafts the actor may not read.

The permission a route checks must govern everything its response contains and everything its write touches. Several routes today check one name and return data that another name governs, relying on the built-in ladder to hold both. A custom role can hold one name without the other, so phase 2 checks each route against this rule.

Entries are scoped; collection schemas are not. The admin manifest shows every collection's name, fields and taxonomies to every admin user, because the admin needs them to render, and `GET /_emdash/api/schema/collections` shows them to every holder of `schema:read`. The sidebar and the command palette list only the collections the actor holds a content permission in.

MCP tools call the same helpers with the same permission names as their REST counterparts and pass the tool's `collection` argument. Read tools that check no permission today get the Subscriber-level permission of their REST counterpart, which changes nothing for built-in roles. Where a tool's role level differs from the REST permission today, such as `media_create`, phase 1 settles each difference on its own, with the REST permission as the default.

### Draft-only edits

`content:edit_own_drafts` lets the owner save, lock and set terms on an entry while its status is `draft`. It also satisfies four routes on such an entry that require `content:edit_own` or `content:edit_any` today: discarding the draft, restoring the entry from the trash, duplicating it and creating a translation of it. Duplicating and translating keep their `content:create` check. As with the existing draft-only writes, each of these fails when the entry's status changed after the check. The built-in Contributor holds `content:edit_own_drafts`, so from phase 1 a Contributor can do these four things with their own drafts.

### Own drafts only

`content:read_own_drafts` is a collection-eligible permission at Contributor in the map, and `content:read_drafts` includes it ([Check](#check)). An actor that holds it without `content:read_drafts` in a collection, through a custom base role or an assignment, reads the non-published state of the entries it owns there: drafts, scheduled entries, revisions, comparisons, preview URLs and trashed entries. Entries it does not own appear to it as they appear to `content:read`: published entries only, and 404 for an unpublished one. Every built-in role from Contributor up holds `content:read_drafts`, so none of them sees less than today.

One read policy in core, beside `entryEditAccess`, decides what an actor reads of a collection's entries. Routes call it and neither compare owners nor check `content:read_drafts` themselves:

```ts
entryReadAccess(actor: Actor | null, entry: { authorId: string; status: string }, resource: { collection: string }): "drafts" | "published" | null
entryListScope(actor: Actor | null, resource: { collection: string }): "all" | "published" | { publishedOrOwner: string }
```

- `entryReadAccess` answers `"drafts"` when the actor may read the entry's non-published state, through `content:read_drafts` or through `content:read_own_drafts` on an entry it owns. It answers `"published"` when the actor holds `content:read` but no draft access to the entry, so the route serves the published state and answers 404 for an unpublished entry, and `null` without `content:read`.
- `entryListScope` answers which rows a list query keeps: every row, published rows only, or published rows together with the unpublished rows whose `author_id` is the given user id. The repositories turn the answer into the query's predicate.
- Both answers derive from the same permissions and the same ownership helper, including its empty-owner rule. Today the content list forces `status: "published"` and the entry read hides an unpublished entry, each after its own `content:read_drafts` check; phase 4 moves such checks into the policy. A later rule, such as co-owners or group access to entries, adds a case to `entryReadAccess` and a form to `entryListScope`'s answer, and no route changes.

Routes about one entry decide with `entryReadAccess`: the entry read, its revisions, compare, preview URL, terms, translations and references, and a revision read by id. Some of these routes do not read the entry's owner before their handler runs today, such as compare and a revision read by id. For an actor that holds only `content:read_own_drafts`, such a route reads the owner first, which costs one query. Actors that hold `content:read_drafts` in the collection skip that lookup, because `content:read_drafts` decides without the owner.

The co-editing join route requires `entryReadAccess` to answer `"drafts"`, whatever the entry's status, because a room carries the entry's draft content. An actor that holds only `content:read_own_drafts` joins the rooms of the entries it owns and is refused for the others.

Routes that list entries apply `entryListScope` to their query. For an actor that holds only `content:read_own_drafts` in the collection, that adds one predicate: the row's status is `published`, or its `author_id` is the actor. The content list and its counts, the calendar, the dashboard and the MCP list tools use it, and the trash lists only the actor's own entries. The predicate is part of the existing query and uses the `author_id` index, so it adds no round trip. Filters, sorts and text search in that query see only the rows the predicate keeps.

Three surfaces keep requiring `content:read_drafts`, so their queries carry no owner predicate: search for non-published statuses in REST and MCP, the collection's authors list, which names the authors of unpublished entries, and media usage details, which list every entry that uses a file. An actor with only `content:read_own_drafts` gets published results from search and 403 from the other two. Reference fields resolve only to published entries for such an actor, even when the referenced draft is its own.

### Plugins

The plugin route contract does not change. A route names a core permission and defaults to `plugins:manage`. The dispatcher passes the actor, so a user whose base role holds the named permission can call the route. On the entry editor's extension route (`content/{collection}/{id}/plugin-extensions/…`), the host passes the collection from its own route, after checking it against the extension's collection list and loading the entry from it, so a collection assignment can satisfy that route. The plugin's request body never supplies the collection. The general plugin route has no trusted collection, so only the base role satisfies it. `ctx.user.role` in plugin routes and `actor.role` in content hooks, whose `ActorInfo` type stays separate from `Actor`, carry the base role's compatibility level.

A plugin route runs with the plugin's capabilities, not with the caller's permissions: the plugin context is built per plugin, and a plugin that reads or writes content through its capabilities reaches every collection. The permission on the route decides who may call it; what the route then does is bounded by the plugin. A policy hook that compares `actor.role` therefore sees Sam from the example as a Subscriber.

Plugin pages, dashboard widgets and sandboxed editor panels are offered to every role today and gated only by their routes; trusted editor panels and list columns compare `minRole` with the level. Phase 1 makes plugin pages, dashboard widgets and sandboxed editor panels visible by permission. Trusted editor panels and list columns keep `minRole`, compared with the compatibility level. Whether visibility comes from the backing route or from a field on the page is the open decision in #3034; this RFC requires only that it is a permission name.

### Tokens

Effective access stays the token's scopes intersected with the actor's permissions. For a user with a custom base role or with role assignments, the allowed scopes are derived from both: a scope is offered when the actor holds its permission through the base role or in at least one collection through an assignment, and checks still apply the collection. `admin` and `mcp:tools` are never offered to a custom base role, and assignments never add them. Approval in the device flow and the authorization-code flow, the code exchange and the refresh all clamp scopes with the actor's permissions. A built-in base role without assignments keeps `scopesForRole` unchanged. Personal API tokens and OAuth clients stay managed by the built-in Admin role, through the Admin-level permissions phase 1 adds for them: `auth:manage_api_tokens` and `auth:manage_oauth_clients`.

### Visual editing

Edit mode on site pages requires `content:edit_own` and `content:read_drafts` from the base role, because edit mode serves drafts in every collection. The middleware and the toolbar script both check these names instead of `role >= 30`; the toolbar reads them from the `permissions` field of `/auth/me`. Built-in roles get the same result as today. A collection assignment gives no edit mode, and `content:read_own_drafts` does not satisfy the check.

### Identity providers

`roleMapping` and `defaultRole` in the Cloudflare Access configuration and `defaultRole` in the Atmosphere configuration accept a role slug in addition to a number, and set the base role. A slug that names no role at sign-in falls back to Subscriber and is logged with the `[auth]` prefix. Role sync in the Cloudflare Access configuration (`syncRoles`) leaves a user whose base role is custom untouched: a level from the provider applies to built-in base roles only, and the provider assigns a custom base role only through a slug. Role sync never touches role assignments. Collection access from an identity provider comes through groups: #5085 maps provider groups to EmDash groups with `groupMapping`, and a group carries assignments.

### Managing roles

Managing roles and role assignments is user management: listing and reading require `users:read`, and writes require `users:manage`. A custom role cannot hold a reserved permission:

| Reserved permission                                                     | Reason                                                                                                                              |
| ----------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `users:read`, `users:invite`, `users:manage`, `auth:manage_connections` | They decide who may sign in and with which role.                                                                                    |
| `settings:manage`                                                       | It sets the Site URL that magic-link, invite and recovery links are built from when neither `siteUrl` nor `EMDASH_SITE_URL` is set. |
| `plugins:manage`                                                        | It installs plugins and writes their settings; an installed email plugin delivers sign-in links when no other provider is active.   |
| `schema:manage`                                                         | It alters and deletes collections the role may not read.                                                                            |
| `import:execute`, `transfer:import`                                     | They write content in every collection.                                                                                             |
| `backups:manage`, `transfer:export`                                     | They read every collection.                                                                                                         |
| `auth:manage_api_tokens`, `auth:manage_oauth_clients`                   | They issue credentials.                                                                                                             |

A write that includes a reserved permission is rejected. `content:delete_permanent`, `comments:delete`, `comments:settings`, `redirects:manage`, `search:manage` and `updates:read` stay grantable.

| Method and path                                   | Purpose                                                                                                                                                                        |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `GET /_emdash/api/admin/roles`                    | `{ items }` of built-in and custom roles; built-in ones are read-only, and each custom role carries its compatibility level, its number of users and its number of assignments |
| `POST /_emdash/api/admin/roles`                   | Create from `{ slug, label, description?, permissions }`                                                                                                                       |
| `GET /_emdash/api/admin/roles/{slug}`             | One role                                                                                                                                                                       |
| `PUT /_emdash/api/admin/roles/{slug}`             | Replace label, description and permissions; the slug is immutable                                                                                                              |
| `DELETE /_emdash/api/admin/roles/{slug}`          | Delete a role that no user, unexpired invite, allowed domain or assignment references; expired invites that reference it are removed in the same transaction                   |
| `GET /_emdash/api/admin/role-assignments`         | `{ items, nextCursor? }`, filterable by `subjectType`, `subjectId`, `scopeType` and `scopeId`                                                                                  |
| `POST /_emdash/api/admin/role-assignments`        | Create from `{ subject: { type: "user", id }, role, scope: { type: "collection", collection } }`, where `role` is a custom or built-in role slug                               |
| `DELETE /_emdash/api/admin/role-assignments/{id}` | Remove one assignment                                                                                                                                                          |

The assignment routes take the subject and scope as objects, so #5085 adds groups and entry scopes to the same routes. Every route returns these error codes:

| Code               | When                                                                                                                                                                                                                                                        |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `VALIDATION_ERROR` | Invalid slug, unknown permission, a reserved permission; for an assignment, a subject other than a user, a scope other than a collection, the built-in Admin role, a collection that does not exist, or a role that holds no collection-eligible permission |
| `CONFLICT`         | The slug exists or names a built-in role, or the user already holds that role in that collection                                                                                                                                                            |
| `ROLE_IN_USE`      | Delete of a role referenced by a user, an unexpired invite, an allowed domain or an assignment, with the number of each                                                                                                                                     |
| `NOT_FOUND`        | No role, user or assignment with that slug or id                                                                                                                                                                                                            |

The user, invite and allowed-domain routes accept a role slug for the base role wherever they accept a level today. The invite and allowed-domain routes also accept `collectionAccess: [{ role, collection }]`, validated like an assignment and stored in their assignment tables. The existing rules stay: a user cannot change their own role, and the last-admin guard counts enabled users with the built-in Admin role.

Accepting an invite reads the invite's assignment rows together with its token. The token's deletion, the new user and the user's assignments are then written in one atomic step, a transaction or one batch on D1, so the person has the collection access the Admin picked from the first request. A self-signup from an allowed domain copies that domain's rows the same way. The roles cannot disappear in between, because a role that an unexpired invite or an allowed domain references cannot be deleted. A collection deleted in between took its invite and domain rows with it, so the user gets the remaining access.

- **CLI.** `emdash role list|get|create|update|delete` and `emdash access list|grant|revoke` for role assignments, going through the REST API like `emdash menu` and `emdash taxonomy`.
- **Seed.** `SeedFile` gains `roles?: SeedRole[]` with the shape of the create body. Applying a seed creates missing roles and updates existing ones by slug. `emdash export-seed` writes the section. A seed holds no users, so it holds no user assignments; #5085 adds assignments for groups.

### Role editor

A Roles page in the Admin group of the sidebar, beside Users, lists the roles and edits custom ones. Opening it requires `users:read`, and changing a role requires `users:manage`. Both are reserved, so in practice only the built-in Admin sees the page.

- **Custom roles.** A table shows each role's label, slug and description, a summary of its permissions ("Content: Read, Read drafts, Create" and the number of other permissions), its compatibility level, its number of users and its number of assignments. Deleting a role asks for confirmation and is refused with `ROLE_IN_USE` while a user, an unexpired invite, an allowed domain or an assignment uses it.
- **Built-in roles.** They are listed read-only. "Start a role from this" opens the editor with that role's permissions, without the reserved ones, as a template.

The editor is a dialog:

- **Name, slug and description.** The slug cannot change once the role exists, because seed files and identity providers refer to the role by it.
- **Content.** One row with a column per content permission, `content:read_own_drafts` included. The row applies in every collection when the role is someone's base role, and in the assigned collection when it is assigned. A permission that a wider one includes ([Check](#check)) shows as checked and disabled, and names the permission that includes it.
- **Everything else.** The site-wide permissions as checkboxes, grouped by area, such as Media, Taxonomies and Comments. They apply only when the role is a base role; a note says that an assignment activates only the content permissions. Reserved permissions cannot be selected, and a note in their area names them.
- **Compatibility level.** The dialog shows the level the role gets as a base role and updates it as permissions change.

### Collection access

The collection picker sits where a role is given to someone, not in the role:

- **User.** The user's edit screen shows the base role and, below it, a Collection access list of the user's assignments as role and collection, with add and remove.
- **Invite and allowed domain.** The invite dialog and the allowed-domain dialog take the base role and optional Collection access rows of role and collection.

The role picker in a Collection access row lists roles that hold at least one collection-eligible permission, without the built-in Admin. When the base role already holds every permission an assignment would add in that collection, the row says so, because an assignment cannot narrow the base role.

### Localization and accessibility

Permission names stay identifiers; the admin shows a translated label and description for each, and custom role labels are site data that is not translated. The content permissions are a table with column headers, and each cell and site-wide permission is a labelled checkbox. Each Collection access row labels its role and collection pickers.

## Compatibility and migration

- **Existing sites.** No step is required. Every user keeps a built-in base role, `role_id` is `NULL`, and no user has assignments.
- **Migration.** One migration creates `_emdash_roles`, `_emdash_role_assignments`, `_emdash_invite_assignments` and `_emdash_allowed_domain_assignments`, and adds the three nullable columns and their indexes, guarded by existence checks (`ifNotExists` for the tables and indexes, a column check before each `ALTER TABLE`) so it can restart after any statement. `down` drops the columns and the tables.
- **Rolling deploy, old code on the new schema.** Code deployed before the migration ignores the new tables and columns and reads the level, so a user's assignments have no effect there and the user acts with the base role. A role change made by an old version writes only `users.role`, which the new version ignores while `role_id` is set. A custom-role invite accepted by an old version creates a user with the built-in role at the stored level, and the custom base role and the invite's collection access are lost. Admins should not assign custom roles or collection access until every running version knows them; the changeset says so.
- **Rollback.** An older version reads `users.role`, which holds the base role's compatibility level, and ignores assignments, so a user keeps at most the built-in role their base role contains, or Subscriber.
- **Site transfer.** The roles and assignment tables are not portable, like the other auth tables, so a transfer import brings no users, roles or assignments.
- **Public API.** `/auth/me` gains fields and changes none. The authorization helpers gain an optional argument. Identity-provider options accept a slug in addition to a number. `Permission` gains `content:read_own_drafts`. No export is removed.
- **Deprecated `search:read`.** No route checks `search:read`. It stays in the map and in `Permission`, marked deprecated, because a plugin route that names a permission missing from the map is refused with 500 `INVALID_PLUGIN_ROUTE`. The role editor does not offer it; the roles API and the seed accept it. The next major release removes it.
- **Behavior change for built-in roles.** They keep their permissions, and the roles from Contributor up gain `content:read_own_drafts`, which `content:read_drafts` already covers. From phase 1, a Contributor can discard, restore, duplicate and translate their own drafts ([Draft-only edits](#draft-only-edits)). Phase 1 also changes what the admin offers them, so it stops offering actions the server refuses, and settles MCP tools whose level differs from the REST permission; each such change is listed in that phase's changeset.
- **Documentation.** The role table in the authentication guide stays valid for built-in roles. A new page covers custom roles, collection access, the seed section and the compatibility level.

## Security and privacy

- **Untrusted keys.** Per-collection permissions are looked up with `Object.hasOwn`, because `constructor` is a valid collection slug.
- **Privilege escalation.** Custom roles cannot hold the [reserved permissions](#managing-roles), so the compatibility level of a custom base role never reaches 50, and the last-admin guard never counts a user with a custom base role. An assignment activates only collection-eligible permissions, none of them reserved, and the built-in Admin role cannot be assigned, so an assignment never grants user management, settings or schema access. Only `users:manage`, which only the built-in Admin holds, creates assignments.
- **The base role acts across collections.** An assignment activates only `content:*` and `editorial:*` permissions in its collection. Every permission of the base role acts on the whole site: `bylines:manage` deleting a byline clears it from entries in every collection, `taxonomies:manage` deleting a term removes its assignments everywhere, `media:edit_any` and `media:delete_any` change files that any collection uses, `comments:moderate` reads every collection's comments with author email and IP hash, and a slug change writes the site-wide redirect table. A user who should stay inside some collections needs a base role without these.
- **No field-level permissions.** Field read restrictions have leaked through filtering, sorting and relation traversal in other CMSs: Strapi [GHSA-rjg2-95x7-8qmx](https://github.com/strapi/strapi/security/advisories/GHSA-rjg2-95x7-8qmx), Payload [GHSA-9g87-32v6-3c2r](https://github.com/payloadcms/payload/security/advisories/GHSA-9g87-32v6-3c2r) and [GHSA-fpww-c55p-cjv6](https://github.com/payloadcms/payload/security/advisories/GHSA-fpww-c55p-cjv6). A collection check runs once per request and collection before any query runs, so filters, sorts and joins inside the query cannot bypass it. Reads that cross collections still have to apply it, which [Verification](#verification) covers.
- **Owner predicate.** `content:read_own_drafts` is the one rule that filters rows. It is a fixed predicate on `status` and `author_id` with no part supplied by the request, every list surface carries it for an actor that holds only that permission, and filters and sorts run on the rows it keeps. [Verification](#verification) tests each list surface with another user's draft.
- **Kept invariants.** Users without `content:read_drafts` keep receiving 404 for unpublished entries, apart from their own entries when they hold `content:read_own_drafts`. The empty-owner rule, the last-admin guard, the ban on changing one's own role and scope clamping at token refresh stay.
- **Open co-editing rooms.** A room authorizes each save as the saving user, with the role and assignments it reads at that moment, so an edited role or a removed assignment applies to the room's next save. A connection that only reads keeps receiving edits until it is 15 minutes old and joins again, which is the bound the co-editing design sets for every access change. Editing a role applies that bound to every user who holds it.
- **Privacy.** No new personal data is stored. `/auth/me` returns only the caller's own permissions.

## Performance

- **Logged-out routes.** No change. Anonymous requests load no user and no role. The query-count snapshots for logged-out routes must not change.
- **Authenticated requests.** No additional round trip, whether the base role is built-in or custom and whether the user has assignments. The join and the subquery ride in the existing user lookup.

A [prototype](https://github.com/danielmlr/emdash/tree/poc/custom-roles) ([findings](https://github.com/danielmlr/emdash/blob/poc/custom-roles/demos/custom-roles/FINDINGS.md)) measured database queries per request on a Node.js and SQLite demo site with `EMDASH_QUERY_LOG=1`, on a freshly seeded database, after one warm-up request per route and role. It implemented an earlier version of this design, in which a custom role carried its collections. `jobs-editor` there was a role scoped to `jobs`, the counterpart of Sam's Staff base role with Publisher on Jobs; `site-editor` is a custom role without collection scope, the counterpart of a custom base role here.

| Request                         | Anonymous | Admin | Editor | Contributor | `jobs-editor` | `site-editor` |
| ------------------------------- | --------- | ----- | ------ | ----------- | ------------- | ------------- |
| `GET /`                         | 6         | 7     | 7      | 7           | 7             | 7             |
| `GET /jobs`                     | 6         | 7     | 7      | 7           | 7             | 7             |
| `GET /_emdash/api/auth/me`      | 401       | 1     | 1      | 1           | 1             | 1             |
| `GET /_emdash/api/content/jobs` | 401       | 5     | 5      | 5           | 5             | 5             |
| `GET /_emdash/api/dashboard`    | 401       | 14    | 14     | 14          | 10            | 14            |

The extra query on authenticated pages is the existing user lookup, which carries the role through the join. `jobs-editor` reads one collection on the dashboard, so it runs fewer queries. `pnpm query-counts` matches the committed logged-out snapshots for SQLite and D1 in count and query text. Under this design, the assignments ride in the same lookup, so Sam's counts are expected to match the `jobs-editor` column; the subquery changes the user lookup's text and not its count. Phase 2 measures the per-role counts on SQLite and D1, which the prototype has not done for D1. An anonymous request to an API route is refused with 401 and has no count.

## Failure handling

- **Stored role with invalid JSON.** The role yields no permissions, so every check that depends on it denies, and the error is logged with the `[auth]` prefix. An Admin repairs the role through the API or the editor.
- **Role row missing.** A reference to a missing role yields no permissions, so a user whose base role is missing is refused until an Admin assigns a role.
- **Role update interrupted on D1.** The role update runs as one batch. If a batch is lost, the update is idempotent and saving the role again repairs the stored levels.
- **Signup interrupted.** The token's deletion, the user and the user's assignments are one atomic write, so an interrupted signup leaves the invite usable and creates no user.
- **Seed with an unknown permission.** Seed validation fails before anything is written, naming the role and the permission.
- **Assignment written by a newer release.** During a rolling deploy or after a rollback, older code reads an assignment whose subject type or scope type it does not know. That assignment yields no permissions on the older code, so access that depends on it is refused until every running version knows the type.

## Verification

- **Equivalence.** For each built-in role and each permission, `hasPermission` returns what `role >= Permissions[permission]` returns, and `/auth/me` lists exactly the permissions for which it returns true.
- **Scope.** Route tests with a user who holds a role in one collection cover the content routes, the routes without a collection in the URL, the 404/403 distinction in an unreachable collection, search with an empty narrowed list, the dashboard, the calendar, reference reads and writes into a collection the user may not read, and the plugin extension route. The same custom role assigned in two collections works in both. A built-in Editor assigned in one collection gains no site-wide permission and no access to other collections.
- **Assignments.** The API refuses an assignment of the built-in Admin role, of a role without a collection-eligible permission, in a missing collection, and a duplicate. Deleting a role is refused with `ROLE_IN_USE` while a user, an unexpired invite, an allowed domain or an assignment references it. Deleting a user or a collection removes its assignments.
- **Invites and allowed domains.** An invite and an allowed-domain default with collection access give the new user those assignments on the first request, and an interrupted signup leaves neither the user nor the assignments.
- **Permission governs the response.** For each route, a test with a custom role that holds only the checked permission shows that the response contains nothing and the write touches nothing that another permission governs.
- **Draft-only edits.** A Contributor discards, restores, duplicates and translates their own draft, and is refused for a published entry and for another user's draft.
- **Own drafts.** With an actor that holds `content:read_own_drafts`, once through a custom base role and once through an assignment, and another user's draft in the same collection, each single-entry route answers 404 for that draft; the content list, its counts, the trash, the calendar, the dashboard and the MCP list tools omit it; and search, the authors list and media usage do not reveal it. The actor's own draft appears on every surface that does not require `content:read_drafts`. For each built-in role, `entryReadAccess` and `entryListScope` give what the routes give today.
- **Co-editing.** A user with a role in one collection joins a room in that collection as a co-editor and is refused in a collection they cannot reach. A room's save as that user is decided by the user's role and assignments, and after a role edit or a removed assignment takes away the edit permission, the room's next save as that user is refused.
- **Reserved permissions.** The API, the seed and the role editor refuse each reserved permission.
- **Parity.** One table of operations drives REST and MCP tests, so both surfaces are asserted against the same permission.
- **Query counts.** The logged-out snapshots do not change. A test asserts the round trips of an authenticated content request with a built-in base role, with a custom base role, and with assignments, and that the three are equal.
- **Migration.** Upgrade from existing data, retry after a partial run, the adapter fallback before the migration, the check constraint, and every supported dialect with `describeEachDialect`.
- **Compatibility level.** Derivation tests, a test that no assignment changes `users.role`, and a test that code reading only `users.role` never grants more than the base role, apart from the two exceptions under [Compatibility level](#compatibility-level).
- **Admin.** Playwright runs Sam from the example through the sidebar, an entry in `jobs`, and a direct URL to an entry in `posts`, and sends an invite with collection access. The role editor and the Collection access list are checked in Arabic.

## Rollout and implementation

| Phase | Content                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Schema change |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------- |
| 1     | The `Actor` and `PermissionResource` types and the optional resource on the checks, which decides nothing yet (#5390). Permission names replace the role comparisons in the user-management, API token and OAuth client routes, MCP and visual editing, with a new Admin-level name where none exists yet. Effective permissions in `/auth/me`, with the equivalence test. `useCan` in the admin. Plugin pages, widgets and panels visible by permission. Draft-only edits.                                                                                                                                                          | None          |
| 2     | `_emdash_roles`, `_emdash_role_assignments` for users in collections, the invite and allowed-domain assignment tables, and the references. `customRole` and `assignments` on the actor, the resource deciding in the checks, and `requireEntryPerm` for single-entry checks. Collection scope in content routes, cross-collection reads and MCP tools. The roles and role-assignment APIs, collection access on invites and allowed domains, the seed section and the CLI. Role slugs in identity-provider mappings. Token scopes derived from the base role and assignments. Custom roles in the user role picker. The route audit. | Additive      |
| 3     | The [role editor](#role-editor): a Roles page and a permission matrix that can start from a built-in role as a template. [Collection access](#collection-access) on the user, invite and allowed-domain screens. Documentation.                                                                                                                                                                                                                                                                                                                                                                                                      | None          |
| 4     | `content:read_own_drafts` in the map and the role editor. The read policy, `entryReadAccess` and `entryListScope`, on the single-entry routes, the list routes and the MCP list tools.                                                                                                                                                                                                                                                                                                                                                                                                                                               | None          |

Each phase is a separate set of pull requests and ships without a feature flag. Phase 1 can ship on its own. Phase 4 needs phase 2, because only a custom role, as a base role or in an assignment, can hold `content:read_own_drafts` without `content:read_drafts`. I will implement all four phases, in order.

### Reconciliation with related work

[User groups and resource-scoped roles](https://github.com/emdash-cms/emdash/pull/5085) shares `_emdash_role_assignments`. This RFC creates the table with all of its columns and writes users at collection scope. That proposal adds groups and entry scopes, extends the subquery under [Loading the role](#loading-the-role) to group membership, adds `entryCollections` to `scopedPermissions`, and lets invites and allowed domains carry groups beside the assignment rows here. Its entry rules plug into the entry-level helpers under [Check](#check) and the read policy under [Own drafts only](#own-drafts-only). The draft revision permission its Draft editor role needs is settled separately.

[Editorial comments](https://github.com/emdash-cms/emdash/pull/4126) adds `editorial:comment` and `editorial:manage` and names this RFC. Both permissions are collection-eligible, because every editorial route has the collection in its path. Its mentionable-users endpoint, which it places per entry for a future collection-scoped model, lists users who hold `editorial:comment` and `content:read_drafts` in the entry's collection, through the base role or an assignment. If both are accepted, the second to land carries this.

[Real-time co-editing](real-time-co-editing.md) adds a room per entry, with routes for joining a room, saving a recovery revision and listing who edited a revision. Each route has the collection in its path, so its checks take the collection like the other content routes. The join route requires `content:read_drafts` and uses the entry edit check to admit a caller as a co-editor or a viewer. A room saves as one of its editors and reads that user and the user's assignments by id, through the lookups under [Loading the role](#loading-the-role). Co-editing is implemented first, so phase 2 carries these changes.

## Alternatives

### One minimum role per collection

A nullable `min_role` on the collection, checked next to the permission, which I proposed on #824. It needs one column and no new concept, but it is one-dimensional: whoever passes the higher threshold also passes the lower one, so it cannot express two departments that must not edit each other's collections. It does not cover #2332 either.

### Collections stored in the role

An earlier version of this RFC stored the collections in the role, as `grants.collections`. One person per collection worked, but each collection needed its own role: Publisher on Jobs and Publisher on Events were two roles with the same permissions, and an edit to one did not reach the other. Groups and single entries would have needed assignments anyway. With the collection on the assignment, one role serves every collection, and the base role stays the one number older code reads.

### Built-in role plus a collection list

A user keeps a built-in level and gains a list of collections. This keeps roles ordered and is smaller than roles as data. It covers the collection cases and not #2332, and the first request for "Editor without one permission" would need a second migration.

### Generated permission names per collection

Drupal and Craft generate permission names per content type (`edit any $type_id content`, `saveEntries:<section uid>`). In EmDash the permission names are a closed type that installed plugins reference, so generated names would change a public contract. A collection on the assignment reaches the same granularity.

### Access functions in site code

Payload and Keystone let site code decide each operation. EmDash collections are created at runtime in the admin, and roles need to be managed there too.

### Veto hooks in a site plugin

`content:beforeSave` and `content:beforePublish` receive the actor and the collection, so a site plugin can already refuse saves and publications per user and collection. That covers writes only: lists, reads and the admin still show every collection, and deletion, restore and discarding a draft run no hook that both knows the actor and can refuse.

### Policies with filters, and relationship tuples

Directus-style policies and the tuple model that #824 opens with express row-level and delegated access. Both decide per row, so every query that reads content carries their constraint. The requests in [Problem and user case](#problem-and-user-case) do not need that.

### A probe and a second query

The user lookup could carry only an `EXISTS` probe for assignments, as #5085 proposes, and the auth middleware could load them with a second query when the probe is true. That keeps the user query the same on every dialect. A user with assignments would then pay one round trip on every authenticated request, and `requestCached` cannot absorb it, because the auth middleware runs before the request context exists. The subquery reads the same index entries the probe would and returns the rows with them.

### Object cache instead of a join

Caching role rows and assignments in the object cache with invalidation on writes avoids touching the user query. The object cache is optional and off by default, so it cannot meet the round-trip goal on every site, and an edited role would apply only after invalidation reaches the isolate.

### Requiring the Subscriber permissions

Every custom role could be required to contain the Subscriber permissions. That would remove the first exception under [Compatibility level](#compatibility-level). It would also rule out base roles like `staff` that must not read other collections through the admin and the API.

### Recomputing the level on upgrade

A release that adds a permission at or below a stored level could recompute the level of every custom role. Each such release would then need a data migration over users, invites and allowed domains. Authorization checks in core read the roles, so a stale level reaches only code that compares the level itself.

### Several base roles per user

A user could hold several site-wide roles whose permissions add up, so an Admin combines roles instead of defining one for each combination. That needs a compatibility level derived from the union, and an Admin who checks why a user can do something anywhere on the site has to read every role the user holds. A user holds one base role, assignments add roles in single collections, and a combination of site-wide permissions is a role of its own.

## Drawbacks

- **New core permissions do not reach custom roles.** A built-in role receives a new permission through the map. A custom role holds what it was given, so an upgrade can leave it without access to a new feature until an Admin grants it. The editorial-comments permissions are the first instance.
- **Roles are no longer ordered.** Code and documentation that say "at least Editor" have no meaning for a custom role. Code that compares the level sees a custom base role as the largest built-in role it contains and never sees assignments, so a `minRole` on a plugin panel hides the panel from a user who holds the permissions behind it through a custom role or an assignment.
- **The level overstates two kinds of custom base role.** Code that compares the level sees a base role narrower than Subscriber as a Subscriber, and keeps a level stored before a release added a permission until the role's next update ([Compatibility level](#compatibility-level)).
- **Assignments only add.** An assignment cannot narrow what the base role grants. A user who should work in one collection needs a base role without content permissions, such as `staff` in the example; with Editor as the base role, an assignment changes nothing.
- **A heavier user lookup.** Every authenticated request runs the join and the subquery, and the subquery has a SQLite and a PostgreSQL form to keep in step.

## Open questions

None.
