---
title: Nested media folders
type: rfc
status: proposed
authors:
  - Noah Pham (@khoinguyenpham04)
champion: Noah Pham (@khoinguyenpham04)
sponsor: Noah Pham (@khoinguyenpham04)
discussions:
  - https://github.com/emdash-cms/emdash/discussions/3986
  - https://github.com/emdash-cms/emdash/discussions/4936
created: 2026-12-08
---

# Nested media folders

## Summary

Media Library folders can hold folders. Each folder has at most one parent, and each media item stays in at most one folder or the Main library.

- Folders can be created inside folders, renamed, moved and deleted in the admin, over REST, over MCP, from plugins and from the CLI.
- Deleting a folder moves its media and its child folders to its parent. It never deletes a file.
- Moving or renaming a folder never changes a media item's ID, storage key or URL.
- The Media Library lists a folder's media alone or with every folder below it.
- An existing site upgrades without a table rebuild, and every existing folder stays where it is.

Logged-out routes run no new queries.

## Problem and user case

The Media Library has flat, shared folders ([#2584](https://github.com/emdash-cms/emdash/pull/2584), [#2586](https://github.com/emdash-cms/emdash/pull/2586)). Each local media item is in one folder or in the Main library, and a folder can't hold folders.

- **Nesting.** "To properly organise a site with more than a couple dozen pictures, you really need to be able to nest folders" ([#3986](https://github.com/emdash-cms/emdash/discussions/3986), also raised in [#4080](https://github.com/emdash-cms/emdash/issues/4080)). A site with years of event photos needs **Events › 2026 › Conference**, not one flat list of folder names.
- **Agents.** The MCP server has no folder tools. [Media Library folder management through MCP](https://github.com/emdash-cms/emdash/pull/4937) proposes them for flat folders and leaves nesting out.
- **Plugins.** `ctx.media` can't choose a folder when it uploads ([#4885](https://github.com/emdash-cms/emdash/issues/4885)), so importer and sync plugins drop everything into the Main library.

### Prior art

- **One parent.** Google Drive moved from files in several folders to one parent plus shortcuts in 2020, to reduce "confusion about how files are owned" ([announcement](https://workspace.google.com/blog/product-announcements/simplifying-google-drives-folder-structure-and-sharing-models)).
- **Folders apart from URLs.** Cloudinary's dynamic folders decouple an asset's folder from its public ID and URL, after fixed folders made renaming impossible ([folder modes](https://cloudinary.com/documentation/folder_modes)). EmDash folders already work this way.
- **Folder deletes.** Folder deletes that cascade to files, or that behave differently in the app and the API, have caused bugs in Strapi, Craft, Directus and Payload. An open Payload pull request makes moving contents to the parent the default ([payloadcms/payload#19282](https://github.com/payloadcms/payload/pull/19282)).

## Example

Ana (Editor role) has 4,000 images imported from WordPress, all in the Main library.

In the Media Library she creates **Events**, opens it, and creates **2026** inside it. The breadcrumb reads **Media Library › Events › 2026**. She connects her MCP client and asks it to file the conference photos. The client finds **2026** with `media_folder_list`, pages through the Main library with `media_list`, picks the 209 images whose filenames mention the conference, and calls `media_update` with the folder ID of **2026** for each one. The images keep their URLs, and the pages that show them don't change.

A year later she creates **Archive** and moves **Events** into it. Everything under **Events** moves with it in one change, and no media item is touched.

She then deletes **Archive**. Its child folder **Events**, with everything inside it, moves to the top level, and the delete dialog said so before she confirmed. No file is deleted.

## Goals

- Folders inside folders, up to 10 levels deep, with names unique among siblings.
- Create, rename, move and delete folders without changing a media item's ID, storage key, URL or usage records, and without deleting files. Moving or renaming a folder keeps every media item in the folder it was in; deleting a folder moves its contents to the parent.
- List a folder's media alone or with every folder below it.
- The same folder operations in the admin, REST, MCP, plugins and the CLI.
- Upgrade every supported database, including D1, without rebuilding `media_folders` and without moving any media item.
- No new queries on logged-out routes, and only additive changes.

## Non-goals

- A media item in more than one folder, or shortcuts.
- Folder paths in storage keys or URLs.
- Per-folder permissions. Resource-scoped roles ([#5085](https://github.com/emdash-cms/emdash/pull/5085)) can treat a folder as a resource later.
- Folders for content entries.
- Deleting a folder together with its files.
- Tags, a media trash, bulk operations beyond today's, or an activity record. Each can be its own proposal.
- Folders for external media providers.

## Detailed design

[Appendix A](#appendix-a-interfaces) lists the routes, tools and plugin methods, and [Appendix B](#appendix-b-folder-keys-and-statements) the folder keys and statements.

### Current behavior

- **Storage.** `media_folders(id, name, name_key)` has a site-wide `UNIQUE(name_key)`, where `name_key` is the trimmed name, NFKC-normalized and lowercased. `media.folder_id` references `media_folders.id` with `ON DELETE SET NULL` and has an index, and deleting a folder relies on that foreign key to return its media to the Main library.
- **Routes.** The folder list is paginated (at most 100 per page), ordered by `name_key` and searched on it. Folder routes need `media:read` to read and `media:edit_any` (Editor) to write. `PUT /_emdash/api/media/{id}` moves an item with `folderId` under `media:edit_own` or `media:edit_any`.
- **Uploads.** Multipart and signed uploads take `folderId`. Deduplication by content hash is on by default and returns the existing item wherever it is filed. The admin turns it off when uploading into a folder, so each such upload creates a new item.
- **Admin.** The Media Library keeps the open folder in `?folder=`.
- **Plugins and sandboxes.** `ctx.media` uploads and lists without a folder. The Cloudflare and workerd sandbox bridges insert `media` rows with their own SQL.
- **Site transfer** exports `media_folders` and `media`, requires both to be empty on import, and checks `nameKey` as a site-wide unique key.

### Folders

A folder has at most one parent, and `media_folders.parent_id` is null for a top-level folder. The Main library is the root: media with a null `folder_id` is in it, and the API keeps `"unfiled"` as its name.

- **Names** are unique among siblings, compared by their NFKC-normalized, lowercased form. New and renamed folders can't contain control characters (U+0000–U+001F, U+007F); existing names keep working. Nesting is at most 10 levels deep.
- **Keys.** The site-wide `UNIQUE(name_key)` stays. `name_key` becomes the normalized name for a top-level folder, and the parent ID, U+001F and the normalized name for a child folder. Existing folders are all top-level, so their keys don't change. A new `name_norm` column holds the normalized name alone, for ordering and search. Every create, rename and move writes `name_norm` from `name`. Renames build the key in SQL from the row's current `parent_id`, and moves match on the `name` they read, so a concurrent rename or move can't leave a name and key that disagree ([Appendix B](#appendix-b-folder-keys-and-statements)).
- **Listing.** `GET /_emdash/api/media/folders` without `parentId` keeps paging through every folder, as today. `parentId=root` lists top-level folders and `parentId={id}` a folder's children. Lists are ordered and searched by `name_norm`, falling back to `name_key` while it's null, with an index on `(parent_id, name_norm)`, and cursors encode `name_norm`. Cursors issued before the upgrade stay valid for top-level folders, whose keys equal their normalized names. Each item gains `parentId`, `folderCount` and `mediaCount`, the number of direct child folders and of ready media items, computed in the list query. With `q` and no `parentId`, the list searches every folder; with both, it searches that folder's children. Search results add `path`, the folder's ancestors from the top.
- **Reading.** `GET /_emdash/api/media/folders/{id}` adds `parentId`, the counts and `path`.
- **Creating and moving.** `POST` takes an optional `parentId`. `PUT` takes `name`, `parentId` or both, in one statement: `parentId: null` moves the folder to the top level, an omitted `parentId` keeps its parent, and a body with neither field is a `VALIDATION_ERROR`. A move into the folder itself or one of its descendants is refused with `FOLDER_CYCLE`, a create or move past the depth limit with `FOLDER_TOO_DEEP`, a missing parent with `NOT_FOUND`, and a sibling name clash with `CONFLICT`. `POST` and `PUT` return the folder as `GET /_emdash/api/media/folders/{id}` does, read back after the write. Each create and move checks its parent, depth and cycle in the same statement as the write on SQLite and D1, and every folder write takes a transaction-scoped advisory lock on PostgreSQL.
- **Deleting** a folder moves its media and its child folders to its parent, then deletes the row. A child folder whose name clashes with one already in the parent makes the delete fail with `CONFLICT`, naming the clashing folders, before anything moves. Media IDs, storage keys, URLs and usage records don't change. The moves and the delete run in one D1 batch or one PostgreSQL or SQLite transaction, and each statement checks that the folder still has the parent the delete read, so a concurrent move or delete makes the batch change nothing and the delete is retried. Media that older code adds to the folder during a rolling deploy still goes to the Main library through the foreign key.
- **Orphans.** During a rolling deploy, older code can delete a folder that has child folders, leaving them with a `parent_id` that no longer exists. `parentId=root` lists such orphans with the top-level folders, folder reads return their `parentId` as null, and moving, renaming or deleting one treats it as top-level and gives it a top-level key, in the same statement that checks the parent is missing ([Appendix B](#appendix-b-folder-keys-and-statements)).
- **Permissions** don't change: `media:edit_any` creates, renames, moves and deletes folders, and moving a media item needs `media:edit_own` or `media:edit_any` on that item.

### Media in folders

- **Listing.** `GET /_emdash/api/media` takes `includeSubfolders=1` with a `folderId`, which matches media in that folder and every folder below it through a recursive common table expression in the list query. Without it, `folderId` matches the folder alone, as today. With `folderId=unfiled` it matches every media item, because every folder is below the Main library. Without `folderId` the list already includes every folder, and `includeSubfolders` changes nothing.
- **Moving** media keeps using `folderId` on `PUT /_emdash/api/media/{id}`, now with any folder at any depth.
- **Uploads into a folder** keep today's admin behavior, which skips deduplication. MCP and CLI uploads that name a folder skip it too, so an upload always lands in the folder it names, and REST keeps deduplicating by default. Plugin uploads never deduplicate, as today. An upload that names a missing folder fails with `NOT_FOUND` instead of a server error, and `folderId: "unfiled"` means the Main library on every upload route, including signed uploads.

### Admin

- **Browsing.** The Media Library and the media picker show the open folder's child folders above its media, with breadcrumbs from the Main library to the open folder. `?folder=` keeps the open folder, so existing links work. An **Include subfolders** switch lists the media of every folder below.
- **Organizing.** **New folder** creates a folder inside the open one. A folder's menu renames, moves and deletes it. The move dialogs show the folder tree. The folder move dialog disables the folder itself, its descendants, and every folder where the moved subtree would pass the depth limit. The media move dialog can target any folder.
- **Deleting.** The delete dialog names how many media items and child folders move to the parent, and that no file is deleted.
- **Localization.** New strings go through Lingui, layouts use logical properties, breadcrumb separators flip in right-to-left locales, and the screens are checked in Arabic.

### MCP, plugins and the CLI

- **MCP.** This RFC builds on the five folder tools and the `folderId` arguments that [#4937](https://github.com/emdash-cms/emdash/pull/4937) proposes. Its tools gain `parentId`, `path` and the counts, `media_folder_list` gains `parentId`, `media_list` gains `includeSubfolders`, and `media_upload` gains `folderId` ([Appendix A](#mcp-tools)). `media_folder_update` with `parentId: null` moves a folder to the top level, and `media_folder_delete` moves the folder's contents to its parent.
- **Plugins.** `ctx.media.folders` lists and reads folders under `media:read`, and creates, updates, ensures and deletes them under `media:write`. `ctx.media.list` takes `folderId` and `includeSubfolders`, `upload` and `getUploadUrl` take `folderId`, and `move` sets an item's folder under `media:write` ([Appendix A](#plugin-api)). Every plugin folder, move and upload write checks the site write fence and records the write, inside and outside requests. Both sandbox bridges and their wrappers forward `folders`, `move`, the list options and `folderId` on uploads to the shared core functions, instead of writing the column with their own SQL, and plugin uploads keep skipping deduplication. `ensure` takes 1 to 10 segments, checks every segment and the depth limit before it creates anything, and a segment another request creates at the same time is read back instead of failing.
- **The CLI** gains `emdash media folders` with `list`, `get`, `create`, `rename`, `move` and `delete`, `--folder` on `emdash media upload` and `emdash media list`, `--include-subfolders` on `emdash media list`, and `emdash media move`.
- **The client** keeps its signatures and widens them: `mediaFolderCreate(name, options?)` takes `parentId`, `mediaFolderUpdate(id, input)` takes a name string as today or `{ name?, parentId? }`, `mediaFolderList` takes `parentId`, `mediaList` takes `includeSubfolders`, and `mediaUpload` takes `folderId` and `deduplicate`. The CLI sends `deduplicate: false` with `--folder`.

## Compatibility and migration

- **Migration.** One additive, forward-only migration adds `parent_id TEXT NULL` and `name_norm TEXT NULL` to `media_folders`, with an index on `(parent_id, name_norm)`, and backfills `name_norm` from `name_key`. Each statement can run again after a partial upgrade. `parent_id` has no foreign key, so no table is rebuilt. Rebuilding `media_folders` on D1 would fire `ON DELETE SET NULL` on `media.folder_id`, because D1 ignores `PRAGMA foreign_keys = OFF`, and move every media item to the Main library.
- **Additive interfaces.** Folder lists without `parentId` return every folder, as today. Folder items gain fields. `folderId: "unfiled"` keeps its meaning. Permissions, token scopes and plugin capabilities don't change.
- **Rolling deploys.** Older code lists nested folders as a flat list and can leave orphans when it deletes a folder with children. Newer code lists orphans at the top level and tolerates a null `name_norm`. A child folder that older code renames gets a top-level key and a stale `name_norm` until newer code renames or moves it.
- **Rolling back** to an older version keeps every folder and assignment readable. Nested folders show as one flat list.
- **Site transfer** adds a `media_folder_tree` package feature, which a package declares only when a folder has a parent, so older EmDash versions refuse such packages by feature, and flat-folder packages stay readable by them. A `media_folder` record gains `parentId`, added to the topological parent properties and the folder's references, and the folder reader exports it with `parent_id` as its parent column. `nameKey` stays on the wire. `name_norm` becomes a derived column, and import computes `name_norm` and `name_key` from the folder's `name` and its remapped `parentId`, overriding the package's `nameKey`; read-back verification compares against those values. The unique-key check normalizes `name` and pairs it with `parentId`.
- **Pending proposals.** This RFC changes what [#4937](https://github.com/emdash-cms/emdash/pull/4937) proposes. If #4937 merges first, this design pull request amends `proposals/media-folders-mcp.md`; if this RFC is accepted first, #4937 is reconciled with it before it merges. The changes are:
  - Its non-goals no longer exclude nesting, uploads into a folder or CLI commands. Bulk moves and external providers stay out of scope.
  - `media_folder_delete` moves the folder's media and child folders to its parent instead of clearing assignments, can fail with `CONFLICT` on a child-name clash, and its required description says so.
  - Folder results add `parentId`, the counts and `path` to the IDs and names it returns.
  - `media_folder_update` takes `name`, `parentId` or both, instead of requiring `name`.
  - Folder writes can fail with `FOLDER_CYCLE` and `FOLDER_TOO_DEEP`.
  - `media_upload` takes `folderId` and skips deduplication when it names a folder.
  - A migration is required, where #4937 needs none.
- **Deprecations:** none.

## Security and privacy

- **Authorization** doesn't change. Folders are shared and have no owner. Folder writes need `media:edit_any`, and moving a media item checks that item's owner with `media:edit_own` or `media:edit_any`.
- **Untrusted input.** Folder names reject control characters, keep the existing 200-character limit and are parameterized in every query. `parentId` is validated as a folder ID, and folder writes reject `"root"` with `VALIDATION_ERROR`.
- **Recursive queries** are bounded by the depth limit and the cycle check, so a corrupted tree can't make them run without end.
- **Write fences.** Folder routes already sit under `/_emdash/api/media`, where the site write fence applies, MCP folder tools are fenced by the registration wrapper, and plugin folder, move and upload writes check the fence themselves.

## Performance

- **Logged-out routes** run no new queries. Rendering reads stored media values, and the file route doesn't read folders.
- **Folder lists** stay one query, with child and media counts as grouped subqueries and the `(parent_id, name_norm)` index for a folder's children. The top-level list also matches orphans, which needs a check of each folder's parent; `media_folders` holds only folders, so that stays small. `path` for search results adds one recursive expression bounded at 10 levels.
- **Media lists** stay one query, plus a count when paged. `includeSubfolders` adds a recursive common table expression over `media_folders` and uses the existing index on `media.folder_id`.
- **Writes.** A folder move is one statement, however many folders and media items sit below it. A folder delete is three statements.
- **Measurements** before acceptance cover folder and media lists at 100,000 media items and 1,000 folders up to 10 levels deep, on D1 and PostgreSQL ([Acceptance gates](#acceptance-gates)).

## Failure handling

| Failure                                                                     | What happens                                                                                               |
| --------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Two concurrent folder moves would make a cycle                              | One statement on SQLite and D1, and the advisory lock on PostgreSQL, refuse the second with `FOLDER_CYCLE` |
| A folder is created under a parent that is being deleted                    | The create's `EXISTS` check, or the advisory lock on PostgreSQL, refuses it with `NOT_FOUND`               |
| A folder is renamed while it moves                                          | The move matches on the name it read, changes nothing, and is retried                                      |
| A folder moves, or its parent is deleted, while the folder is being deleted | The delete's guard makes it change nothing, and it reads again and retries once                            |
| A folder delete fails part way                                              | The batch or transaction rolls back, and the folder keeps its contents                                     |
| An upload names a folder that doesn't exist                                 | The upload fails with `NOT_FOUND`                                                                          |
| A child folder's name clashes with one in the parent during a delete        | The delete fails with `CONFLICT` and names the clashing folders                                            |
| Older code deletes a folder with children during a rolling deploy           | The children are listed at the top level until newer code moves, renames or deletes them                   |

## Verification

- **Integration tests on SQLite, libSQL and PostgreSQL** (`describeEachDialect`): the migration on a site with filed media, restarted after each statement; sibling-scoped names; listing by `parentId` with counts and `path`; media lists with `includeSubfolders`, including from the Main library; uploads into a folder, into a missing folder and with `"unfiled"`; creates, renames, moves and combined rename-and-moves; cycles and the depth limit; deletes that move contents to the parent, including clashes and orphans; renames that race a move; old cursors; the client's widened signatures with today's arguments.
- **workerd tests on D1:** the migration on a database whose media are in folders leaves every `folder_id` unchanged, the cycle check runs in the move statement, and a folder delete racing a move changes nothing.
- **MCP transport tests:** the nesting arguments on every folder tool, `includeSubfolders`, uploads into a folder, and scope and role refusals.
- **Plugin tests:** `ctx.media.folders`, `move`, `ensure` racing itself, uploads into a folder without deduplication, and the write fence during an import, through the in-process runtime and both sandbox bridges.
- **Transfer tests:** a site with nested folders exports and imports with remapped IDs, a flat-folder package still imports into an older version, and an older version refuses a package with nesting.
- **Playwright tests:** the [Example](#example) through the admin, the move dialog's disabled targets, the delete dialog, the breadcrumbs, and Arabic.
- **Query-count snapshots** show no change on logged-out routes.

### Acceptance gates

- The migration runs on D1 against a copy of a site with media in folders, and no item changes folder.
- Listing with `includeSubfolders` and the cycle-safe move work on SQLite, D1 and PostgreSQL, and two opposite concurrent moves on PostgreSQL never make a cycle.
- Folder and media lists are measured at 100,000 media items and 1,000 folders up to 10 levels deep on D1 and PostgreSQL, and the results are published in the design PR.

## Rollout and implementation

One implementation pull request ships nesting end to end: the migration, repositories and routes, the admin, MCP, plugins and sandbox bridges, the CLI, the client, site transfer, docs and a changeset. It needs no feature flag. If #4937 is implemented first, this change extends its tools; otherwise it adds them as #4937 describes, with nesting.

## Alternatives

- **Media in several folders, or shortcuts.** Google Drive moved away from several parents because ownership and inherited permissions became hard to follow.
- **Folder paths in storage keys and URLs.** A move would change URLs that pages, emails and printed codes hold, as Cloudinary's fixed folders did.
- **Rebuilding `media_folders` with `UNIQUE(parent_id, name_key)`.** On D1, dropping the old table fires `ON DELETE SET NULL` and moves every media item to the Main library.
- **A materialized path column.** Listing a subtree becomes a prefix match, but every move and rename rewrites the path of every folder below it, and paths grow with depth and name length.
- **A closure table.** Subtree queries need no recursion, but every move rewrites the rows for its whole subtree, and the extra table needs its own migration, transfer support and rolling-deploy handling.
- **Deleting a folder's contents with it.** It's the failure mode the prior art warns about, and files deleted through a folder would skip any future trash or usage check.

## Drawbacks

- **Two kinds of folder key.** Code that reads `name_key` must use `name_norm` for display, ordering and search.
- **Recursive queries.** `includeSubfolders`, cycle checks and `path` use recursive common table expressions, which are bounded but cost more than the flat queries they replace.
- **Rolling deploys** can leave orphans and stale keys until newer code touches the folder.
- **MCP clients** still file media one `media_update` call at a time.

## Open questions

- Is a depth limit of 10 right?
- Should the Media Library let people select several items and move them together in this change, or leave that to a later proposal?
- Should uploads into a folder deduplicate library-wide and offer to move the existing item, instead of creating a copy?

## Appendix A: Interfaces

### REST routes

Paths are under `/_emdash/api`.

| Route                        | Change                                                                                                | Permission                           | Token scope   |
| ---------------------------- | ----------------------------------------------------------------------------------------------------- | ------------------------------------ | ------------- |
| `GET /media/folders`         | `parentId` (`root` or an ID); items gain `parentId`, counts and, with `q`, `path`                     | `media:read`                         | `media:read`  |
| `POST /media/folders`        | optional `parentId`; returns the folder as `GET` does                                                 | `media:edit_any`                     | `media:write` |
| `GET /media/folders/{id}`    | adds `parentId`, counts and `path`                                                                    | `media:read`                         | `media:read`  |
| `PUT /media/folders/{id}`    | `name`, `parentId` or both; `parentId: null` moves to the top level; returns the folder as `GET` does | `media:edit_any`                     | `media:write` |
| `DELETE /media/folders/{id}` | moves contents to the parent                                                                          | `media:edit_any`                     | `media:write` |
| `POST /media`                | `folderId` naming a missing folder returns `NOT_FOUND`                                                | `media:upload`                       | `media:write` |
| `POST /media/upload-url`     | accepts `folderId: "unfiled"`; a missing folder returns `NOT_FOUND`                                   | `media:upload`                       | `media:write` |
| `GET /media`                 | `includeSubfolders=1` with `folderId`, including `unfiled`                                            | `media:read`                         | `media:read`  |
| `PUT /media/{id}`            | `folderId` accepts any folder                                                                         | `media:edit_own` or `media:edit_any` | `media:write` |

New error codes are `FOLDER_CYCLE` (409) and `FOLDER_TOO_DEEP` (409). A sibling clash stays `CONFLICT` (409), and a missing folder or parent `NOT_FOUND` (404).

### MCP tools

The tools are those of [#4937](https://github.com/emdash-cms/emdash/pull/4937), with its rules:

- Reads need `media:read`. Folder writes need `media:write` and the Editor role.
- `media_folder_list` and `media_folder_get` are annotated read-only, `media_folder_create` and `media_folder_update` neither read-only nor destructive, and `media_folder_delete` destructive. `media_folder_create` isn't idempotent.
- `"unfiled"` means the Main library. `media_list` takes `folderId` as `"unfiled"` or an ID and rejects null, and `media_update` takes null or `"unfiled"` to move an item to the Main library.

Folder writes take `parentId: null` for the top level, and only `media_folder_list` accepts `"root"`, so a write given `"root"` fails with `VALIDATION_ERROR`. Create and update return the folder as `media_folder_get` does, and delete returns `{ deleted: true }`. This RFC adds:

| Tool                  | Addition                                                                                                                |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `media_folder_list`   | `parentId?` (`"root"` or an ID); items add `parentId`, counts and, with `q`, `path`                                     |
| `media_folder_get`    | adds `parentId`, counts and `path`                                                                                      |
| `media_folder_create` | `parentId?`                                                                                                             |
| `media_folder_update` | `parentId?`, alone or with `name`; `null` moves to the top level                                                        |
| `media_folder_delete` | moves the folder's media and child folders to its parent, and its description says so; `CONFLICT` on a child-name clash |
| `media_list`          | `includeSubfolders?` with `folderId`, including `"unfiled"`                                                             |
| `media_upload`        | `folderId?`; skips deduplication when set to a folder                                                                   |

### Plugin API

```ts
interface MediaFolder {
	id: string;
	name: string;
	parentId: string | null;
	folderCount: number;
	mediaCount: number;
	path?: { id: string; name: string }[]; // from get(), create(), update() and ensure(), and from list() with q
}

interface MediaFolderAccess {
	// media:read
	list(options?: {
		parentId?: string | null;
		q?: string;
		limit?: number;
		cursor?: string;
	}): Promise<PaginatedResult<MediaFolder>>;
	get(id: string): Promise<MediaFolder | null>;

	// media:write
	create?(name: string, options?: { parentId?: string | null }): Promise<MediaFolder>;
	update?(id: string, patch: { name?: string; parentId?: string | null }): Promise<MediaFolder>;
	ensure?(path: string[]): Promise<MediaFolder>; // creates missing folders along the path
	delete?(id: string): Promise<boolean>; // moves contents to the parent
}

interface MediaAccess {
	// Existing methods are unchanged, apart from the options below.
	folders?: MediaFolderAccess; // present with media:read
	list(
		options?: MediaListOptions & { folderId?: string | null; includeSubfolders?: boolean },
	): Promise<PaginatedResult<MediaItem>>;

	// media:write
	upload?(
		filename: string,
		contentType: string,
		bytes: ArrayBuffer,
		options?: { folderId?: string | null },
	): Promise<{ mediaId: string; storageKey: string; url: string }>;
	getUploadUrl?(
		filename: string,
		contentType: string,
		options?: { folderId?: string | null },
	): Promise<{ uploadUrl: string; mediaId: string }>;
	move?(id: string, folderId: string | null): Promise<MediaItem>;
}
```

`MediaItem.folderId` already exists. `folderId: null` means the Main library.

### Tables

| Table           | Change                                                                                               |
| --------------- | ---------------------------------------------------------------------------------------------------- |
| `media_folders` | `parent_id TEXT NULL`, `name_norm TEXT NULL`; `idx_media_folders_parent_name (parent_id, name_norm)` |

## Appendix B: Folder keys and statements

**Keys.** For a folder with normalized name `n`:

- top-level: `name_key = n`
- child of `p`: `name_key = p || U+001F || n`

`name_norm = n` in both cases. Folder IDs are ULIDs and new names can't contain U+001F, so a top-level key can't equal a child's, and the unique index rejects any clash with an older name. The site-wide `UNIQUE(name_key)` enforces sibling uniqueness.

Keys are computed in application code and bound as one parameter wherever the parent is known, because PostgreSQL can't pick a `||` operator for two untyped parameters. Where SQL joins a column to a parameter, the column fixes the type.

**Creates** under a parent are an `INSERT … SELECT` whose `WHERE` requires the parent to exist and its depth to be below 10, using the `ancestors` expression below.

**Renames** build the key from the row's current parent, with `:suffix` bound to U+001F followed by the normalized name. The same statement moves an orphan to the top level, so a concurrent move into a live parent can't be undone by a stale read:

```sql
UPDATE media_folders
SET name = :name,
    name_norm = :norm,
    parent_id = CASE
      WHEN parent_id IS NULL
        OR NOT EXISTS (SELECT 1 FROM media_folders p WHERE p.id = media_folders.parent_id)
      THEN NULL ELSE parent_id END,
    name_key = CASE
      WHEN parent_id IS NULL
        OR NOT EXISTS (SELECT 1 FROM media_folders p WHERE p.id = media_folders.parent_id)
      THEN :norm ELSE parent_id || :suffix END
WHERE id = :id
```

Every expression in `SET` reads the row as it was before the update, on SQLite, D1 and PostgreSQL.

**Moves** under a parent run as one `UPDATE` whose `WHERE` requires the parent to exist, matches the name it read, and refuses a cycle and a tree deeper than 10 levels. `:key` is `:parent`, U+001F and `:norm`. A `PUT` that renames and moves at once runs this statement with the new `name`, `name_norm` and key in its `SET` and the old name in its `WHERE`.

```sql
UPDATE media_folders
SET parent_id = :parent, name = :newName, name_norm = :norm, name_key = :key
WHERE id = :id
  AND name = :oldName
  AND EXISTS (SELECT 1 FROM media_folders WHERE id = :parent)
  AND NOT EXISTS (
    WITH RECURSIVE ancestors(id, parent_id, depth) AS (
      SELECT id, parent_id, 1 FROM media_folders WHERE id = :parent
      UNION ALL
      SELECT f.id, f.parent_id, a.depth + 1
      FROM media_folders f JOIN ancestors a ON f.id = a.parent_id
      WHERE a.depth < 11
    )
    SELECT 1 FROM ancestors WHERE id = :id
  )
  AND (
    WITH RECURSIVE
      ancestors(id, parent_id, depth) AS (
        SELECT id, parent_id, 1 FROM media_folders WHERE id = :parent
        UNION ALL
        SELECT f.id, f.parent_id, a.depth + 1
        FROM media_folders f JOIN ancestors a ON f.id = a.parent_id
        WHERE a.depth < 11
      ),
      subtree(id, height) AS (
        SELECT id, 1 FROM media_folders WHERE id = :id
        UNION ALL
        SELECT f.id, s.height + 1
        FROM media_folders f JOIN subtree s ON f.parent_id = s.id
        WHERE s.height < 11
      )
    SELECT (SELECT MAX(depth) FROM ancestors) + (SELECT MAX(height) FROM subtree)
  ) <= 10
```

A move to the top level sets `parent_id = NULL`, `name = :newName`, `name_norm = :norm` and `name_key = :norm` with the same name match; it can't make a cycle or deepen the tree. When no row changes, a follow-up read tells `NOT_FOUND`, `FOLDER_CYCLE`, `FOLDER_TOO_DEEP` and a concurrent rename apart, and a rename is retried. SQLite and D1 run each statement alone, so two moves can't both pass the check. On PostgreSQL, every folder create, rename, move and delete runs in a transaction that first takes `pg_advisory_xact_lock` on a constant key for folder writes. Renames need it too: under `READ COMMITTED`, a rename waiting on a concurrent move would recheck the moved row but evaluate the orphan check against its older snapshot, where the new parent may not exist yet.

**Deletes** read the folder's `parent_id`, then refuse with `CONFLICT` when a child folder's `name_norm` matches a folder already in the target. Then one D1 batch, or one transaction on SQLite and PostgreSQL, runs three statements, each with a guard `G` that depends on what the read found:

| The read found                                | Target    | `G`                                                                         |
| --------------------------------------------- | --------- | --------------------------------------------------------------------------- |
| A top-level folder                            | none      | `EXISTS (SELECT 1 FROM media_folders WHERE id = :id AND parent_id IS NULL)` |
| A child of `:parent`, which exists            | `:parent` | the folder still has `parent_id = :parent`, and `:parent` still exists      |
| An orphan, whose parent `:dead` doesn't exist | none      | the folder still has `parent_id = :dead`, and `:dead` still doesn't exist   |

1. `UPDATE media SET folder_id = :target WHERE folder_id = :id AND G`
2. `UPDATE media_folders SET parent_id = :target, name_key = :prefix || COALESCE(name_norm, name_key) WHERE parent_id = :id AND G`, with `:prefix` bound to the target and U+001F, or `name_key = COALESCE(name_norm, name_key)` with `parent_id = NULL` when there is no target
3. `DELETE FROM media_folders WHERE id = :id AND G`

Statements bind null only for the target, never inside `G`, so PostgreSQL never infers the type of a lone null parameter. When `G` is false, nothing changes, and the delete reads again and retries once, then fails with `CONFLICT`, or with `NOT_FOUND` when the folder is gone. An orphan is deleted like a top-level folder, so its contents go to the top level. `name_norm` is null only on folders that older code created during a rolling deploy, which are top-level, so `COALESCE` yields the normalized name. A clash that appears after the check fails the unique key and rolls back the whole delete.
