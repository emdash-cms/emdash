---
title: User groups and resource-scoped roles
type: rfc
status: proposed
authors:
  - Matt Kane (@ascorbic)
champion: Matt Kane (@ascorbic)
sponsor: Matt Kane (@ascorbic)
discussions:
  - https://github.com/emdash-cms/emdash/discussions/4132
  - https://github.com/emdash-cms/emdash/discussions/3717
initiative: https://github.com/emdash-cms/emdash/issues/5547
created: 2026-11-25
---

# User groups and resource-scoped roles

## Summary

Admins assign a role to a person or a group in a collection or on selected entries. Someone can publish Jobs and prepare draft revisions in Pages. A second person gets the same access by joining the same group. Site-wide access stays with each user's one base role.

### Relationship to the custom roles proposal

This RFC extends [Custom roles and collection-scoped permissions](https://github.com/emdash-cms/emdash/pull/4156). That RFC defines roles as sets of permissions, gives every user one base role, and creates `_emdash_role_assignments`, which gives a user a role in one collection. Its collection checks in REST and MCP, cross-collection queries, role editor and compatibility guarantees apply here unchanged.

This RFC adds a second subject and a second scope to the same table: a group can hold an assignment as well as a user, and an assignment can name a single entry as well as a collection. `#4156` creates the table with every column these rows need, so this RFC adds rows and no columns to it.

This RFC covers editorial and administrative access to public content. Restricted readership for private or audience-limited content, and any content-side container for grouping entries (such as spaces, folders, or access presets), are left out of scope until their own requirements are settled.

## Problem and user case

[Custom roles and collection-scoped permissions](https://github.com/emdash-cms/emdash/pull/4156) lets a site define custom roles and give a user a role in chosen collections through role assignments, while keeping one base role per user. That covers single-collection editors (such as a `jobs-editor`) without complicating simple sites.

Two recurring cases on larger sites fall outside assignments made one user and one collection at a time:

1. **Subsets of entries inside one large collection.** Marketing and documentation sites often keep hundreds of entries in a single `Pages` collection that shares blocks, fields, and routing. Collection-level permissions are all-or-nothing across all of those entries. Splitting `Pages` into one collection per team breaks shared templates and references. Within one collection, a single person often needs different rights on different entries — for example, publishing Events pages while only drafting edits to Careers pages — or multiple teams collaborate on the same set of launch pages (Product drafts, Brand edits copy, Comms publishes).
2. **Many-to-many team membership and identity-provider groups.** People belong to multiple teams. `packages/cloudflare/src/auth/cloudflare-access.ts` already fetches `identity.groups` and GitHub `teams` when it authenticates a request and uses the first matching group to choose a numeric role via `roleMapping`. That single level cannot express simultaneous memberships.

Without groups, each person needs their own copy of every assignment, and a change to a team's access means editing every member. Without entry scope, access inside one collection is all or nothing. Adding a second, unrelated ACL action vocabulary alongside `#4156`'s permissions would force admins to reconcile two overlapping systems. Reusing `#4156`'s roles and assignments keeps one permission model.

## Example

### Onboard two editors with the same responsibilities

An admin gives the Editorial group three assignments. Publisher and Draft editor are reusable custom roles.

| Role         | Scope                      | What a member can do                                                                |
| ------------ | -------------------------- | ----------------------------------------------------------------------------------- |
| Publisher    | Jobs collection            | Create, edit and publish jobs                                                       |
| Draft editor | Pages collection           | Read entries and prepare draft revisions, including on a colleague’s published page |
| Publisher    | Six selected Pages entries | Edit and publish those six pages                                                    |

The admin invites Sam with the Staff base role from `#4156`'s example, which can read and upload media, and selects Editorial. Accepting the invitation adds Sam to the group. Invites and allowed-domain defaults gain an optional group selection alongside the base role. A site can select the same group for signups from an allowed domain or map an identity-provider group to Editorial. The account receives the current assignments through membership. A second invite for Lee refers to the same group.

On first sign-in Sam can upload a photo and publish a job. On an ordinary published Careers page, saving a proposed revision leaves the live revision and public page intact. Both the publish endpoint and MCP refuse Sam’s request to publish it. On a launch page, **Inspect access** shows that Editorial grants Publisher directly on the entry. An older plugin reading Sam’s numeric role sees Subscriber, the compatibility level `#4156` gives a base role narrower than Subscriber. A scoped publishing permission must never raise that number. An existing site-wide Editor retains their base role.

When the launch ends, the admin selects the six entries in **Manage access** and removes Editorial’s Publisher assignments. Sam and Lee retain the collection-wide draft permission. A seventh page receives only the access its collection grants when created. Creating pages requires `content:create` from the base role or a collection assignment.

### Cross-team product launch

Six launch pages in `pages` need collaboration from three teams without forcing one team to own them. An Admin selects the six pages in the `Pages` list, chooses **Manage access**, and assigns:

- `product` -> `draft-editor`
- `brand` -> `copy-editor` (custom role with `content:edit_any`, no publish)
- `comms` -> `publisher`

Each page displays all three assignments and lets an Admin inspect why any user can or cannot perform an action on it.

The Product role can save proposed revisions. Brand can edit entries, and Comms can publish. If Brand also needs draft-only editing, the admin can assign Draft editor to Brand.

## Goals

- Admins can create local user groups and sync memberships from identity providers (starting with Cloudflare Access groups and GitHub teams) without overwriting manual memberships.
- Admins can assign built-in or custom roles from `#4156` to users or groups at collection and entry scope, including bulk assignment across selected entries.
- REST routes, MCP tools, co-editing rooms, editorial comments, and the admin UI evaluate the same effective permissions from the union of a user's base role and matching scoped assignments.
- Scoped assignments activate only the permissions eligible for their scope type and never grant reserved administrative permissions.
- The admin UI surfaces assignments on the resources themselves, on groups, and on user profiles; warns inline when an assignment is shadowed by a broader grant or when a removal leaves access in place; and provides an access-inspection view with grant provenance.
- Anonymous logged-out requests issue zero additional queries. Loading a user's group memberships and collection assignments adds no round trip to any authenticated request.
- All schema changes are additive and support rolling deploys and `manual` migration mode.

## Non-goals

- **Restricted readership and private published content.** Restricting who can read published entries on the public site, search indexes, feeds, sitemaps, route caches, and R2/S3 media URLs requires cache invalidation, inherited-visibility propagation, and media delivery controls. That belongs in a separate RFC.
- **Content-side containers (`Areas`, `Folders`, `Spaces`, or owning `Teams`).** This RFC assigns roles to existing EmDash resources rather than introducing a new container noun. Whether new entries need a reusable access preset or container depends on real creation workflows (see [Open questions](#open-questions)).
- **Tag- or rule-driven entry access.** Taxonomies classify content for readers and editors; adding or removing a term on an entry never changes who can edit or publish it.
- **Site-wide grants through groups.** A group never gives a site-wide role or site-wide permissions. Each user keeps one base role, as in `#4156`, so the compatibility level in `users.role` never shows less than the user can do. Invites, allowed-domain defaults and identity-provider role mapping set the base role.
- **Deny rules or role ceilings.** Assignments only add access; they do not subtract permissions granted by the user's base role or another assignment.
- **Locale-scoped assignments.** Entry assignments apply across locales via `translation_group`, matching `#4156`.
- **Field-level permissions or media-file ACLs.**
- **Approval workflows.** A role without `content:publish_own` or `content:publish_any` cannot publish, which existing permissions express.

## Detailed design

### Prerequisites

From `#4156`:

- The `Actor` and `PermissionResource` types and the resource argument on the checks, which shipped in `#5390`.
- Phase 2: `_emdash_roles`, `_emdash_role_assignments`, `customRole` and `assignments` on the actor, the user-lookup subquery that loads assignments, and the entry-level helpers (`entryEditAccess`, `requireEntryPerm`), which take the entry rather than a bare owner id.
- Phase 4: the shared read policy (`entryReadAccess`, `entryListScope`).

Two further changes land first:

- **Entry routes resolve an entry once.** A route that addresses an entry by ID, or by slug and locale, resolves it to one row and checks and writes that same row. An entry assignment is then always checked against the entry the route changes.
- **External accounts are bound to the provider's subject.** Cloudflare Access matches an account by email today. Before group sync ships, an externally provisioned account records the provider and its subject identifier, and later requests match on them, so group memberships follow the person the provider identifies rather than an email address.

### Terms

| Term             | Meaning                                                                                                                    |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------- |
| Group            | A named set of users (`_emdash_groups`). Holds no permissions of its own.                                                  |
| Subject          | Either a user (`user:{userId}`) or a group (`group:{groupId}`).                                                            |
| Scope            | A target resource identified by `scope_type` and `scope_id`: a collection or an entry.                                     |
| Role assignment  | A binding `(subject, role, scope)` granting the role's scope-eligible permissions to the subject on that scope.            |
| Entry assignment | A role assignment whose scope is one entry, across all of its locales.                                                     |
| Base role        | The user's single site role from `users.role` / `users.role_id` (`#4156`). The only source of site-wide permissions.       |

### Scopes and eligible permissions

A role assignment activates **only** the permissions eligible for its `scope_type`. Site-wide permissions on a built-in or custom role (such as `media:upload`, `settings:read`, `schema:read`, `widgets:manage`, or `menus:manage`) are never activated by an assignment. They come from the base role alone.

| `scope_type` | `scope_id` format                       | Eligible permissions                                             |
| ------------ | --------------------------------------- | ---------------------------------------------------------------- |
| `collection` | `{collection_slug}`                     | `content:*`, `editorial:*`                                       |
| `entry`      | `{collection_slug}:{translation_group}` | Entry-level `content:*` (except `content:create`), `editorial:*` |

The server always derives an entry's `scope_id` from an entry it has loaded. The assignment API takes entry IDs and never accepts a translation group from the request.

Rules for scope eligibility:

- **Reserved permissions and built-in Admin.** Built-in `Role.ADMIN` (50) cannot be used in `_emdash_role_assignments`. Reserved permissions listed in `#4156` (`users:*`, `settings:manage`, `plugins:manage`, `schema:manage`, `import:execute`, `transfer:*`, `backups:manage`, `auth:manage_connections`, and API token / OAuth client management) are never eligible on any scope.
- **No-op assignments rejected at write time.** Creating an assignment whose role contributes zero eligible permissions on the target scope fails with `400 VALIDATION_ERROR`. For example, assigning a role that holds only media permissions to a page is rejected before writing.
- **Duplicating or translating an entry.** `content:create` is collection-scoped rather than entry-scoped: creating a new entry requires `content:create` in the collection (from the base role or a `collection` assignment). Creating a translation of an existing entry where the user holds an `entry` assignment with edit access checks whether the user holds `content:create` in the collection, matching `#4156`.

### Authorization evaluation

`PermissionResource` in `@emdash-cms/auth` gains an optional field, and `Actor` gains one optional field that the user lookup sets:

```ts
export interface PermissionResource {
	collection?: string;
	translationGroup?: string;
}

export interface Actor {
	// ...the fields from #4156
	/** Collections in which the user holds at least one entry assignment, directly or through a group. */
	entryCollections?: readonly string[];
}
```

`actor.assignments` from `#4156` holds the user's collection assignments, direct and through groups, with the same `ActorAssignment` shape. Entry assignments are not loaded with the user, because a user can hold hundreds of them ([Loading groups and assignments](#loading-groups-and-assignments)).

Evaluation for `hasPermission(actor, permission, resource)`:

1. A missing actor is a denial.
2. Check the actor's **base role** using `#4156`'s rules. If allowed, return `true`.
3. If `resource.collection` is set, check `actor.assignments` for that collection using `#4156`'s rules. If allowed, return `true`.
4. If `resource.translationGroup` is also set and `actor.entryCollections` includes the collection, check the entry assignments that the entry helper loaded for that entry:
   - Resolve the assigned role's grants, applying `#4156`'s inclusion rules (for example, `_any` includes `_own` and `content:read_drafts` includes `content:read_own_drafts`).
   - Intersect them with the permissions eligible on `entry` scope.
   - If the result contains `permission`, return `true`.
5. Otherwise return `false`.

A check that names no collection is decided by the base role alone, as in `#4156`.

Ownership checks (`canActOnOwn`) stay unchanged: if `entry.authorId !== ""` and `entry.authorId === actor.id`, check `ownPermission` via `hasPermission(actor, ownPermission, resource)`; otherwise check `anyPermission` via `hasPermission(actor, anyPermission, resource)`. Assigning `Author` to a user on an entry therefore grants `edit_own`/`publish_own` only when they are the entry's author, while assigning `Editor` or a custom `publisher` role (`edit_any`/`publish_any`) applies regardless of `authorId`.

### Content routes, lists, and MCP

- **Reachability.** `#4156`'s check before an entry is loaded (403 in a collection the actor cannot reach) also passes when `actor.entryCollections` includes the collection. On a single-entry route in such a collection, an entry the user has no assignment for answers 404, matching `#4156`'s non-disclosure rule.
- **Single-entry routes.** The entry read, its revisions, compare, preview URL, terms, translations and references, and a revision read by ID decide with `entryReadAccess`, and writes decide with `entryEditAccess` and `requireEntryPerm`. An entry assignment covers every locale of the entry, so the translations route lists all of them.
- **Lists.** Content lists and their counts, trash, calendar, dashboard and MCP list tools apply `entryListScope`. For an actor without collection-wide `content:read_drafts` but with entry assignments in the collection, it adds one predicate to the existing query: an `EXISTS` subquery against `_emdash_role_assignments` matching the row's `translation_group` and the user or one of the user's groups. An actor with collection-wide `content:read` sees published rows as well. Filters, sorts and counts see only the rows the predicate keeps. The predicate adds no round trip.
- **Surfaces that keep requiring collection-wide `content:read_drafts`.** As for `content:read_own_drafts` in `#4156`, three surfaces carry no assignment predicate: search for non-published statuses in REST and MCP, the collection's authors list, and media usage details. An actor whose draft access comes only from entry assignments gets published results from search, when it holds `content:read`, and 403 from the other two.
- **Reference fields.** A reference into another entry resolves with the actor's access to that entry. An entry assignment covers only its own entry, so references to entries outside it resolve to published entries, when the actor holds `content:read` in the target collection, or to nothing.
- **Bulk tagging and revisions without a collection in the URL** take the collection and translation group from the loaded item, as `#4156` does for the collection.
- **MCP.** MCP tools pass the same `PermissionResource` to the shared helpers.

### Draft revisions

Draft editor needs to stage a revision of a colleague's published entry without being able to edit, publish or reschedule it.

- **Its own operation.** Saving a draft revision is a separate route and MCP tool, not a mode of the content update operation. It checks a new draft revision permission against the entry's `PermissionResource`.
- **Closed input.** The input schema accepts field values only. It has no slug, status, schedule, author, byline or live-revision properties, and the route rejects any request that includes one. The route writes only `draft_revision_id` and the new revision row.
- **Publishing.** Publishing a staged revision goes through the existing publish route and its publish check. Holding the draft revision permission never satisfies it.
- **Public responses.** Saving a draft revision leaves the public response unchanged, including when it races a publication of the same entry.

The permission's spelling is settled with the `#4156` author before Phase 2 (see [Open questions](#open-questions)).

### Data model

The design uses the following tables. `#4156` creates `_emdash_role_assignments`; this RFC writes rows with `subject_type = 'group'` and `scope_type = 'entry'` to it.

#### `_emdash_groups`

| Column         | Type               | Notes                                                    |
| -------------- | ------------------ | -------------------------------------------------------- |
| `id`           | `text` primary key | ULID                                                     |
| `slug`         | `text` unique      | `/^[a-z][a-z0-9_-]*$/`, max 63 chars                     |
| `label`        | `text`             | Display name                                             |
| `description`  | `text` nullable    |                                                          |
| `source`       | `text`             | `'local'` or `'idp'`, default `'local'`                  |
| `idp_provider` | `text` nullable    | e.g. `'cloudflare-access'`; null for purely local groups |
| `external_id`  | `text` nullable    | External group name or ID when mapped to an IdP group    |
| `created_at`   | `text`             | `currentTimestamp(db)` default                           |
| `updated_at`   | `text`             | `currentTimestamp(db)` default                           |

Partial unique index `idx__emdash_groups_idp_external` on `(idp_provider, external_id) WHERE idp_provider IS NOT NULL AND external_id IS NOT NULL`.

#### `_emdash_group_members`

| Column       | Type   | Notes                                           |
| ------------ | ------ | ----------------------------------------------- |
| `group_id`   | `text` | FK to `_emdash_groups.id` (`ON DELETE CASCADE`) |
| `user_id`    | `text` | FK to `users.id` (`ON DELETE CASCADE`)          |
| `source`     | `text` | `'local'` or `'idp'`, default `'local'`         |
| `created_at` | `text` | `currentTimestamp(db)` default                  |

Primary key `(group_id, user_id, source)`. Index `idx__emdash_group_members_user_id` on `(user_id)`. A user can hold both a `local` row and an `idp` row in the same group; group member API responses and the admin UI deduplicate by `user_id` and show all active source badges.

#### Sync state on `users`

Two nullable `text` columns on `users` record identity-provider group sync ([Identity provider group sync](#identity-provider-group-sync)):

- `idp_groups_hash`: a hash of the sorted group slugs that sync last applied to the user.
- `idp_groups_synced_at`: when the provider last confirmed those groups.

The user lookup already reads the row, so comparing them costs no query.

#### `_emdash_invite_groups` and `_emdash_allowed_domain_groups`

Two small join tables attach optional initial groups to invites (`auth_tokens.hash`) and allowed signup domains (`allowed_domains.domain`) without altering either existing table:

- `_emdash_invite_groups`: `token_hash` (`text`, FK to `auth_tokens.hash`, `ON DELETE CASCADE`) and `group_id` (`text`, FK to `_emdash_groups.id`, `ON DELETE RESTRICT`), primary key `(token_hash, group_id)`, index on `(group_id)`.
- `_emdash_allowed_domain_groups`: `domain` (`text`, FK to `allowed_domains.domain`, `ON DELETE CASCADE`) and `group_id` (`text`, FK to `_emdash_groups.id`, `ON DELETE RESTRICT`), primary key `(domain, group_id)`, index on `(group_id)`.

#### `_emdash_role_assignments`

`#4156` defines the columns, constraints and indexes. This RFC uses the same table:

| Column          | Type               | Notes                                                                                       |
| --------------- | ------------------ | ------------------------------------------------------------------------------------------- |
| `id`            | `text` primary key | ULID                                                                                        |
| `subject_type`  | `text`             | `'user'` or `'group'`                                                                       |
| `subject_id`    | `text`             | User ID or group ID                                                                         |
| `role_id`       | `text` nullable    | FK to `_emdash_roles.id` (`ON DELETE RESTRICT`)                                             |
| `built_in_role` | `integer` nullable | `10`, `20`, `30`, or `40` (never `50`)                                                      |
| `scope_type`    | `text`             | `'collection'` or `'entry'`                                                                 |
| `scope_id`      | `text`             | Resource identifier per [Scopes and eligible permissions](#scopes-and-eligible-permissions) |
| `created_by`    | `text` nullable    | User ID of the admin who created the assignment                                             |
| `created_at`    | `text`             | `currentTimestamp(db)` default                                                              |

The partial unique indexes from `#4156` include the role, so a subject can hold more than one role in the same scope but not the same role twice. The `(subject_type, subject_id)` and `(scope_type, scope_id)` lookup indexes serve the loading subquery and the list predicate.

Cleanup rules:

- Deleting a group removes expired invite references from `_emdash_invite_groups`, refuses with `409 GROUP_IN_USE` while any unexpired invite or allowed domain references the group, and otherwise deletes its `subject_type = 'group'` rows from `_emdash_role_assignments` in the same handler flow. Deleting a user deletes their `subject_type = 'user'` rows from `_emdash_role_assignments`.
- Deleting a custom role in `#4156` checks `_emdash_role_assignments` in addition to `users`, `auth_tokens`, and `allowed_domains`, and returns `409 ROLE_IN_USE` with the assignment count while referenced.
- Permanently deleting the last locale row of a `translation_group` or deleting a collection removes matching `_emdash_role_assignments` rows.

### Loading groups and assignments

`#4156` loads a user's base role and collection assignments in the user lookups (`getUserById`, `getUserByEmail`, `getUserWithDetails` and `getUsers`), with a join and a scalar subquery in the select list. This RFC extends that subquery to the user's groups and adds a second scalar subquery for the collections in which the user holds entry assignments:

```sql
(
  SELECT json_group_array(json_object(
    'collection', a.scope_id,
    'builtInRole', a.built_in_role,
    'permissions', r.permissions
  ))
  FROM _emdash_role_assignments a
  LEFT JOIN _emdash_roles r ON r.id = a.role_id
  WHERE a.scope_type = 'collection'
    AND (
      (a.subject_type = 'user' AND a.subject_id = users.id)
      OR (a.subject_type = 'group' AND a.subject_id IN (
        SELECT gm.group_id FROM _emdash_group_members gm
        WHERE gm.user_id = users.id
          AND (gm.source = 'local' OR users.idp_groups_synced_at >= ?)
      ))
    )
) AS role_assignments,
(
  SELECT json_group_array(DISTINCT /* collection part of a.scope_id */)
  FROM _emdash_role_assignments a
  WHERE a.scope_type = 'entry'
    AND (/* same subject condition */)
) AS entry_collections
```

The collection part of an entry `scope_id` is the text before the first `:`. One function in `dialect-helpers.ts` emits the SQLite and PostgreSQL forms, as `#4156` does for the JSON array. The bound parameter is the oldest `idp_groups_synced_at` at which the user's identity-provider memberships still count ([Identity provider group sync](#identity-provider-group-sync)). Both subqueries read the `(subject_type, subject_id)` index and the `_emdash_group_members` user index, and return empty arrays for a user without assignments or groups.

- **Anonymous requests** run no user lookup.
- **Collection assignments, direct or through groups,** arrive with the user row, so checks that name a collection stay synchronous and add no round trip.
- **Entry assignments** are not loaded with the user. When `actor.entryCollections` includes a collection, the entry helpers (`entryReadAccess`, `entryEditAccess`, `requireEntryPerm`) load the assignments that match the entry they were given: one indexed query on `(scope_type, scope_id)` for that entry's `scope_id`, filtered to the user and the user's groups. The helpers run it only when the base role and collection assignments have not already decided, and once per entry per request. List routes need no load, because their predicate is part of the list query.
- **Group memberships** for `/auth/me` and the admin are read by those routes, not by the user lookup.

The auth middleware runs before the request context exists, so `requestCached` cannot hold this data; it travels on the actor. Code that authorizes a stored user ID outside a request, such as a co-editing room saving as one of its editors, reads the user through the same lookups and the entry assignments through the same helper.

During a rolling deploy on a `manual` migration site before the group tables exist, the adapter catches the missing-table error, falls back to `#4156`'s lookup without groups, and retries a minute later, as `#4156` does for its own tables. Until the migration runs, users act with their base role and direct collection assignments.

### Identity provider group sync

Cloudflare Access (`packages/cloudflare/src/auth/cloudflare-access.ts`) gains optional configuration alongside `roleMapping` and `syncRoles`:

```ts
cloudflareAccess({
	// Existing single-role mapping stays unchanged
	roleMapping: { "site-admins": 50 },
	defaultRole: 10,
	// New optional group mapping: IdP group or GitHub team -> EmDash group slug
	groupMapping: {
		"editorial-team": "editorial",
		"brand-reviewers": "brand",
	},
	syncGroups: true,
});
```

`groupMapping` keys follow the existing `matchGroupsBy` option, like `roleMapping`: IdP group names by default, or group IDs with `matchGroupsBy: "id"`. IDs survive a rename at the provider, so the documentation recommends them. GitHub teams are matched by `org/team` name.

Cloudflare Access has no separate sign-in step: the auth middleware fetches the Access identity on every request it authenticates, and already compares and writes the synced role there only when it changed. Group sync works the same way:

- EmDash matches `identity.groups` and GitHub teams against `groupMapping`. Unmapped IdP groups are ignored.
- Mapped target slugs that do not yet exist in `_emdash_groups` are logged under `[auth]` and skipped (admins create the target group before enabling the mapping).
- EmDash hashes the sorted list of mapped slugs and compares it with `users.idp_groups_hash`. When the hashes match, sync writes nothing, unless `idp_groups_synced_at` is older than half the maximum membership age, in which case it updates that column alone.
- When the hashes differ, EmDash reconciles only `source = 'idp'` rows in `_emdash_group_members` for that user, adding newly present groups and removing IdP memberships the user no longer holds, and writes the new hash and `idp_groups_synced_at` in the same batch. Rows with `source = 'local'` are never modified by IdP sync.
- A request whose identity omits the `groups` field changes nothing ([Failure handling](#failure-handling)).

Other OIDC and OAuth providers can call the same `syncUserIdpGroups(db, userId, provider, externalGroupIds)` helper when they expose group claims. Those providers report groups only at sign-in, so a membership removed at the provider would otherwise last as long as the user's sessions and API tokens. Identity-provider memberships therefore stop counting once `idp_groups_synced_at` is older than a maximum age, `groupMaxAge`, which defaults to 30 days, and count again at the next sync. Under Cloudflare Access the regular refresh keeps the age well inside that window.

### Effective permissions in `/auth/me` and the admin UI

`/auth/me` adds `groups` and extends `#4156`'s `scopedPermissions` with `entryCollections`:

```json
{
	"groups": [{ "id": "01JZ...", "slug": "editorial", "label": "Editorial" }],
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
				"content:publish_own",
				"content:publish_any"
			]
		},
		"entryCollections": ["pages"]
	}
}
```

- `scopedPermissions.collections` includes the collection assignments a user holds through groups. No assignment adds to `#4156`'s site-wide `permissions` list.
- `entryCollections` lists collections where the user holds at least one entry assignment, so the admin sidebar shows `Pages` even when the user has no collection-wide grant on `pages`.
- To avoid bloating `/auth/me` when a user has hundreds of entry assignments, content list and entry detail responses include the caller's effective entry capabilities (`_access: { canEdit, canEditDraft, canPublish, canDelete, canComment }`) when the user relies on entry assignments in that collection. They are omitted when collection-wide grants already decide every row.
- `useCan(permission, resource)` accepts `{ collection?, translationGroup? }` and reads from `/auth/me` or the loaded entry's `_access`.

#### Admin UI

The admin avoids exposing a raw `(subject, role, scope)` bindings table. Instead, it presents assignments through three views, with progressive disclosure so sites without groups or assignments see no extra chrome on collections or entries:

1. **In context on content (primary workflow).**
   - **Content list bulk action:** Selecting entries enables **Manage access**, letting an Admin add or remove `(user | group, role)` assignments across the selected entries in one step.
   - **Entry editor:** An **Access** section in the sidebar lists direct assignments on the entry (plus a collapsed summary of collection-wide roles that apply).
   - **Collection access:** A collection's settings or header provides an **Access** dialog for assigning groups or users to the whole collection.
   - **Role picker guardrails:** The picker filters to roles that activate at least one permission on the current scope (excluding `Admin`) and displays concise capability chips (`Create · Edit · Publish`) under each role name.
   - **Inline overlap warnings at the point of change:** Before confirming an assignment, the dialog checks the target subject's existing effective access and warns inline when the assignment adds nothing (for example, _"Sam already has publish access here through their site-wide Editor role"_). Before confirming a removal, it warns when members retain access through another group, a direct assignment, or their base role.
2. **Groups page (`Admin -> Groups`, beside Users and Roles).**
   - Lists local and IdP-synced groups with source badges and member counts.
   - Group detail shows members (editable for local memberships, read-only with provider label for IdP memberships) and a **"Where this group has access"** list of all assignments for that group, with quick add/remove.
3. **User detail and "Inspect access" (`Admin -> Users -> {user}`).**
   - Displays the user's base role, group memberships, and rolled-up scoped assignments.
   - **Inspect access** (reachable from both a user profile and an entry's Access panel) evaluates a `(user, resource)` pair and explains each permission with its exact source — base role, direct assignment, or group assignment — or states that no grant covers it.

All admin strings use Lingui (`useLingui` / `<Trans>` / `msg`), all layouts use RTL-safe logical Tailwind classes, and Kumo components (`Dialog`, `Select`, `Badge`, `Button`, `ConfirmDialog`) are used throughout.

### API, CLI, and seed

REST endpoints (all require `X-EmDash-Request: 1` for mutations and Zod body validation via `parseBody`):

| Method and path                                            | Permission     | Purpose                                                                         |
| ---------------------------------------------------------- | -------------- | ------------------------------------------------------------------------------- |
| `GET /_emdash/api/admin/groups`                            | `users:read`   | Paginated `{ items, nextCursor? }` list of groups with member counts            |
| `POST /_emdash/api/admin/groups`                           | `users:manage` | Create a group (`{ slug, label, description? }`)                                |
| `GET /_emdash/api/admin/groups/{slug}`                     | `users:read`   | Group details, members, and assignments                                         |
| `PATCH /_emdash/api/admin/groups/{slug}`                   | `users:manage` | Update label or description                                                     |
| `DELETE /_emdash/api/admin/groups/{slug}`                  | `users:manage` | Delete a group and its memberships and assignments                              |
| `POST /_emdash/api/admin/groups/{slug}/members`            | `users:manage` | Add local members (`{ userIds: string[] }`)                                     |
| `DELETE /_emdash/api/admin/groups/{slug}/members/{userId}` | `users:manage` | Remove only the `source = 'local'` membership (409 if managed solely by IdP)    |
| `GET /_emdash/api/admin/role-assignments`                  | `users:read`   | Paginated list filterable by `subjectType`, `subjectId`, `scopeType`, `scopeId` |
| `POST /_emdash/api/admin/role-assignments`                 | `users:manage` | Create one assignment; returns inline overlap warnings                          |
| `POST /_emdash/api/admin/role-assignments/bulk`            | `users:manage` | Add or remove assignments across up to 100 entries per request                  |
| `DELETE /_emdash/api/admin/role-assignments/{id}`          | `users:manage` | Delete an assignment; returns remaining-access summary                          |
| `GET /_emdash/api/admin/access-explain`                    | `users:read`   | Explain effective permissions and grant sources for `(userId, scope)`           |

The CLI adds `emdash group list|get|create|update|delete|add-member|remove-member` and `emdash access list|grant|revoke|explain`, going through the REST API like `emdash role`, `emdash menu`, and `emdash taxonomy`. `emdash export-seed` writes the `groups` and `roleAssignments` seed sections.

`.emdash/seed.json` adds optional `groups` and `roleAssignments` sections:

```json title=".emdash/seed.json"
{
	"version": "1",
	"groups": [
		{ "slug": "editorial", "label": "Editorial" },
		{ "slug": "brand", "label": "Brand" }
	],
	"roleAssignments": [
		{
			"group": "editorial",
			"role": "publisher",
			"scope": { "type": "collection", "collection": "jobs" }
		},
		{
			"group": "editorial",
			"role": "draft-editor",
			"scope": { "type": "collection", "collection": "pages" }
		}
	]
}
```

A seed holds no users, so it holds group assignments only, at collection scope. Entry assignments are made after the entries exist.

### Tokens, plugins, co-editing, editorial comments, and visual editing

- **API tokens and OAuth.** Effective access stays `token_scopes ∩ effective_permissions`. Token scope clamping derives allowed scopes from the user's base role plus any collection or entry assignments, as `#4156` does for direct assignments, and never offers `admin` or `mcp:tools` unless the base role holds them.
- **Plugins.** `users.role` continues to store the base role's compatibility level from `#4156`. On entry-editor plugin extension routes (`content/{collection}/{id}/plugin-extensions/...`), the host passes `{ collection, translationGroup }` after verifying the entry so entry assignments satisfy the route. General plugin routes have no trusted collection, so only the base role satisfies them, as in `#4156`. Plugins reading the legacy numeric role continue to see the base role’s compatibility level.
- **Real-time co-editing (`proposals/real-time-co-editing.md`).** Room join and room saves authorize through `entryReadAccess` and `entryEditAccess` with `{ collection, translationGroup }`, so an entry-scoped collaborator joins and saves in that room. Revoking an assignment applies on the room's next save (and within the existing 15-minute read-connection bound).
- **Editorial comments (`proposals/editorial-comments.md`).** `editorial:comment` and `editorial:manage` are eligible on `collection` and `entry` scopes. The entry mentionable-users endpoint includes users who hold `editorial:comment` and draft-read access via either their base role or a matching assignment on that collection or entry.
- **Visual editing.** Unchanged from `#4156`: edit mode requires unscoped `content:edit_own` and `content:read_drafts`.

## Compatibility and migration

- **Additive schema only.** `#4156` introduces the shared assignments table. Additive migrations introduce groups, membership, group selections for invites and allowed domains, and the two sync columns on `users`. Existing invites and domains default to an empty selection. Consuming an invite records its local memberships idempotently with account provisioning. An invalid group selection must be resolved before provisioning succeeds.
- **Backwards compatibility.** Existing sites, built-in roles, `#4156` custom roles, plugins, tokens, and Cloudflare Access `roleMapping` configs keep identical behavior with zero configuration changes.
- **Rolling deploys and rollback.** During a rolling deploy before the migration runs in `manual` mode, missing-table errors fall back to `#4156`'s lookup without groups and retry after one minute. Older code reads group and entry assignments as a subject or scope type it does not know, and `#4156` gives such rows no permissions, so rolling back to a build without this feature revokes access that depends on them without failing.
- **Versioning.** Minor version bump in `@emdash-cms/auth`, `emdash`, `@emdash-cms/admin`, and `@emdash-cms/cloudflare`, with user-facing changesets for each changed package.

## Security and privacy

- **Scope isolation.** Every assignment is filtered through the static eligibility map for its `scope_type`. Assigning built-in `Editor` on a collection or entry never grants media, settings, menus, taxonomies, schema, or plugin access. Built-in `Admin` and all `#4156` reserved permissions are rejected on every assignment.
- **One base role.** Groups carry collection and entry assignments only, so the compatibility level in `users.role` that plugins and older code read never shows less site-wide access than the user holds.
- **Non-disclosure (404 vs 403).** On a collection reachable only through entry assignments, single-entry routes return 404 for entries the actor is not assigned to, preventing entry-ID or slug enumeration.
- **No privilege escalation via role edits or group sync.** Only `users:manage` can create groups, edit memberships, or create and delete assignments. IdP group sync only updates explicitly mapped groups.
- **IdP memberships expire.** A membership removed at the provider stops counting on the next Cloudflare Access request, and for sign-in-only providers within `groupMaxAge`, including for the user's API tokens.
- **Accounts bound to the provider subject.** Group sync writes only to the account the provider's subject is bound to ([Prerequisites](#prerequisites)).
- **Entry resolution.** Entry routes check and write the same row, and entry `scope_id` values are derived from loaded entries only ([Prerequisites](#prerequisites)).
- **Bounded bulk writes.** `POST /_emdash/api/admin/role-assignments/bulk` caps request size (100 entries), validates that every target entry exists in the named collection, and chunks SQL statements at `SQL_BATCH_SIZE`.
- **Privacy.** Group lists, memberships, and `access-explain` require `users:read`. `/auth/me` exposes only the signed-in caller's own group memberships and effective scoped permissions.

## Performance

- **Logged-out hot path:** Zero additional queries; `pnpm query-counts` snapshots for SQLite and D1 must remain identical.
- **Authenticated requests:** No additional round trip for groups or collection assignments, direct or through groups. Both ride in `#4156`'s user lookup.
- **Single-entry routes for users with entry assignments in that collection:** One indexed query per entry per request, run only when the base role and collection assignments have not decided. Users without entry assignments in the collection never run it.
- **Lists:** The entry-assignment predicate is an `EXISTS` subquery inside the existing list query, so it adds no round trip and no bound parameters for the assigned entries.
- **Cloudflare Access group sync:** No write while the mapped groups are unchanged, apart from refreshing `idp_groups_synced_at` once per half `groupMaxAge`.
- **Measurement plan:** Record authenticated query counts on both SQLite and D1 (anonymous, base-role user with no assignments, user with 5 group assignments, and user with 200 entry assignments across a 500-entry `pages` collection) before landing Phase 2.

## Failure handling

- **Unknown `scope_type` or invalid role reference:** Treated as zero grants (fail closed) and logged with the `[auth]` prefix.
- **Dangling `scope_id`:** If a collection or entry is deleted outside normal handlers, an orphaned assignment row never matches any active resource and causes no errors. Delete handlers clean up matching rows; a repair/prune CLI option can remove stale rows.
- **Partial failure on D1:** A bulk operation can span multiple batches. Bulk assignment creation uses idempotent inserts (`ON CONFLICT DO NOTHING`) and bulk deletion is idempotent, so retrying a partial request converges to the requested state.
- **IdP sync failure:** If Cloudflare Access `get-identity` fails, existing behavior applies. When the identity omits the `groups` field, sync leaves the `source = 'idp'` memberships, the hash and `idp_groups_synced_at` unchanged, so a run of such responses lets memberships age out under `groupMaxAge` rather than keeping them indefinitely.

## Verification

- **Unit tests (`packages/auth`):** Scope-eligibility filtering, reserved-permission rejection, built-in `Editor` scoped to a collection or entry not leaking site-wide grants such as `media:upload`, collection isolation, additive union across base role + direct assignment + multiple groups, `entryCollections` reachability, and `canActOnOwn` interaction.
- **Database and migration tests (`describeEachDialect` on SQLite and Postgres):** Migration up/down, retry after partial run, missing-table fallback during pre-migration window, the extended user-lookup subquery returning group-derived collection assignments and `entry_collections` on every dialect, unique constraints, cascade cleanup on user/group/entry/collection deletion, and `409 ROLE_IN_USE` when deleting a custom role referenced by an assignment, and `409 GROUP_IN_USE` when deleting a group referenced by an unexpired invite or allowed domain.
- **Route, MCP, and reconciliation tests:** Worked examples (Sam and Lee joining Editorial, staging a Careers revision, and losing launch publishing access), REST and MCP parity table, 404 non-disclosure on unassigned entries, draft revision input rejecting slug, status, schedule, author and live-revision properties, the surfaces that keep requiring collection-wide `content:read_drafts`, co-editing room join/save and revocation, and editorial comments mentionable-users inclusion.
- **IdP sync tests:** Cloudflare Access `groupMapping` adding and removing `source = 'idp'` memberships while preserving `source = 'local'` memberships, matching by group ID under `matchGroupsBy: "id"`, ignoring unmapped groups, no write when the hash is unchanged, IdP memberships no longer counting once `idp_groups_synced_at` is older than `groupMaxAge`, and a missing `groups` payload changing nothing.
- **Query-count tests:** Assert unchanged logged-out snapshots and zero extra round trips for authenticated users with collection assignments, direct or through groups; one extra query on a single-entry route for a user with entry assignments in that collection; benchmark a 500-entry collection list with 200 entry assignments on SQLite and D1.
- **Admin E2E (Playwright, including Arabic RTL):** Bulk **Manage access** on `Pages`, inline overlap warning when assigning a shadowed role, Groups page, User access summary, and **Inspect access** provenance view.

## Rollout and implementation

Three sequential phases, following `#4156`'s collection assignments:

| Phase | Scope                                                                                                                                                                                                                                                                                     | Schema change |
| ----- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- |
| 1     | `_emdash_groups`, `_emdash_group_members`, `_emdash_invite_groups`, and `_emdash_allowed_domain_groups`, the sync columns on `users`, Groups REST API, invite/domain group selections, CLI, seed support, admin Groups page, and Cloudflare Access group sync                             | Additive      |
| 2     | Group and entry assignments in the shared assignments table, the extended user lookup, evaluator and shared read/edit policy integration, draft revisions, REST/MCP/co-editing/editorial-comments enforcement, `/auth/me` and `useCan` updates, bulk assignment API, and `access-explain` | Additive      |
| 3     | Admin **Manage access** UI (entry sidebar, bulk list action, collection access), inline overlap warnings, user access summary, **Inspect access** drawer, and docs                                                                                                                        | None          |

### Reconciliation with related work

- **Custom roles (`#4156`, `proposals/custom-roles.md`):** `#4156` introduces reusable roles, collection assignments, the shared assignments table, the read policy and deletion checks on referenced roles. This RFC adds the group subject and the entry scope, and extends `#4156`'s user-lookup subquery.
- **Co-owners (`#4132`):** Co-owners stay their own concept: they widen who counts as the owner in `canActOnOwn`. Entry assignments cover the cross-team case where someone who is not an owner needs a role on one entry.
- **Editorial comments (`proposals/editorial-comments.md`):** `editorial:comment` and `editorial:manage` participate in `collection` and `entry` scopes; mentionable users include assigned collaborators.
- **Real-time co-editing (`proposals/real-time-co-editing.md`):** Room admission and saves pass `{ collection, translationGroup }` through `entryReadAccess` and `entryEditAccess`.

## Alternatives

### Separate ACL action enum intersected with a role ceiling

An alternative model keeps `#4156` roles as a capability ceiling and adds a separate ACL table with its own levels (`view`, `edit`, `publish`). That introduces a second permission vocabulary alongside `rbac.ts`, makes debugging harder because admins have to consult two layers to know whether a grant took effect, and creates edge cases around `delete_own` leakage and unassigned entries. Reusing `#4156` roles in additive scoped assignments avoids those conflicts.

### Multiple base roles per user

Replacing `users.role_id` with a user-to-roles join table solves combining two collection-scoped roles, but still cannot target subsets of entries inside one collection without duplicating roles for every subset. It also makes the compatibility level in `users.role` ambiguous for plugins and older code. One base role plus collection and entry assignments handles both while keeping the single-role path intact. For the same reason, groups carry no site-wide roles.

### Introducing a content container up front (`Areas`, `Folders`, `Spaces`, or owning `Teams`)

A container column (`area_id`, `folder_id`, `space_id`, or `team_id`) on `ec_*` tables would let hundreds of pages inherit permissions from one parent object, but each candidate carries its own mismatch:

- **Areas** invents an access-only abstraction that duplicates team names without matching how editors think about content.
- **Folders** implies a frontend URL hierarchy (`/events/summit`), creating mismatched expectations or breaking live URLs when permissions change.
- **Single owning Team** breaks on cross-team content such as a product launch where Product drafts, Brand edits, and Comms publishes.
- **Spaces** reshapes top-level navigation and fits a wiki workspace more than a general CMS.

Deferring the container leaves the data model open to adding another `scope_type` later once real creation workflows show what container (if any) editors expect.

### Dynamic rules or taxonomy-driven access

Scoping access by URL prefix or taxonomy term avoids manual assignment, but couples security boundaries to user-editable editorial fields. Changing a slug or removing a tag would silently grant or revoke access, and localized slugs complicate rule matching.

## Drawbacks

- **Additive-only semantics.** A scoped assignment cannot restrict a user whose base role already grants broader access. Sites using scoped access for a team must give those users a minimal base role (such as `Subscriber` or a custom `team-member` role), and the admin UI must warn inline when an assignment is shadowed.
- **No automatic inheritance for newly created entries yet.** Bulk **Manage access** handles existing pages and launch batches, but creating a new page inside a large shared collection requires assigning access after creation unless a follow-up adds an opt-in container or access preset.
- **Uniform role per group assignment.** Assigning a role to a group grants that role to every member of the group. Teams with mixed drafters and publishers need either separate groups (for example `editorial-drafters` and `editorial-publishers`) or individual assignments for publishers.
- **Groups cannot grant site-wide permissions.** A team that needs `media:upload` or another site-wide permission gets it through each member's base role, not through the group.
- **Only `users:manage` can manage assignments in the first release.** Entry owners and collection editors cannot share access to entries they control. Delegated sharing, bounded so a user cannot grant permissions they do not hold, is a follow-up.
- **Custom roles do not automatically receive new core permissions.** Inherited from `#4156`: custom roles used in scoped assignments keep only the permissions they were granted until updated.

## Open questions

1. **Draft revision permission spelling.** [Draft revisions](#draft-revisions) fixes the operation's behavior. The permission name, and whether built-in `Author` receives it for its own entries, are settled with the `#4156` author.
2. **Initial access when creating a new entry in a large shared collection.** For sites with hundreds of entries in one collection (such as `Pages`), how do editors currently decide who should edit and publish a newly created page? Should this RFC stop at bulk/manual assignment (plus optional "copy access" on duplicate), or include an opt-in reusable **Access policy** preset selectable on create?
3. **Serving per-entry capabilities at scale.** When a user holds hundreds of individual entry assignments, returning per-row `_access` from content list and detail endpoints keeps `/auth/me` small, at the cost of computing `_access` on list responses for scoped users. Is that tradeoff preferable to including a bounded entry-grants map in `/auth/me`?
