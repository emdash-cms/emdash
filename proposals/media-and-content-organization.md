---
title: Organize media and content, for editors and agents
type: rfc
status: proposed
authors:
  - Noah Pham (@khoinguyenpham04)
champion: Noah Pham (@khoinguyenpham04)
sponsor: Noah Pham (@khoinguyenpham04)
discussions:
  - https://github.com/emdash-cms/emdash/discussions/3986
  - https://github.com/emdash-cms/emdash/discussions/5146
  - https://github.com/emdash-cms/emdash/discussions/4936
  - https://github.com/emdash-cms/emdash/discussions/4633
  - https://github.com/emdash-cms/emdash/discussions/1655
  - https://github.com/emdash-cms/emdash/discussions/990
created: 2026-12-08
---

# Organize media and content, for editors and agents

## Summary

This RFC gives the Media Library and the content lists one organizing model that people in the admin and agents over MCP, REST and plugins use in the same way, and makes every organizing change previewable, attributed and reversible.

- **Nested folders.** A folder can hold folders. Each media item is in at most one folder, and each folder has at most one parent. Moving or deleting a folder never changes a file's storage key or URL, and never deletes a file.
- **Labels through taxonomies.** A taxonomy can apply to media as well as to collections, so one image can carry several terms (product line, use case, campaign), and templates can query media by term.
- **Media trash.** With the new `mediaTrash` option on, deleting media moves it to a trash it can be restored from. Only Admins delete it permanently, through the new `media:delete_permanent` permission, and a permanent delete of media that is still used needs `force`. The option is off by default in 1.x.
- **One filter vocabulary.** The Media Library, every content list, REST, MCP and the client accept the same filters, and `ctx.media` the ones its capabilities allow, the admin keeps them in the URL, and each user can save named views.
- **Bulk changes on the server.** One endpoint per resource moves, labels, trashes and restores up to 100 items per call, and publishes or unpublishes up to 25 entries. It previews by default (`apply: false`) and reports a result per item.
- **Activity.** Every organizing write records who made it and through what: the admin, an API token, an OAuth client such as an MCP agent, a plugin or the CLI. A batch of changes can be reverted.
- **Suggestions.** An agent or plugin with only the new `media:suggest` permission proposes alt text, captions, folders and terms. People signed in to the admin accept, edit or reject them from a **Needs review** view.

Logged-out routes run no new queries.

## Problem and user case

The Media Library has flat, shared folders ([#2584](https://github.com/emdash-cms/emdash/pull/2584), [#2586](https://github.com/emdash-cms/emdash/pull/2586)). Each local media item is in one folder or in the Main library. Folders can't hold folders, and a media item has no other labels.

- **Nesting.** "To properly organise a site with more than a couple dozen pictures, you really need to be able to nest folders" ([#3986](https://github.com/emdash-cms/emdash/discussions/3986), also raised in [#4080](https://github.com/emdash-cms/emdash/issues/4080)).
- **Several labels per file.** A site with large libraries of product photos needs to tag each image by product line, finish and application, filter the library and the picker by those tags, and render galleries by term ([#5146](https://github.com/emdash-cms/emdash/discussions/5146)). Taxonomies attach only to collections, so terms on WordPress attachments have nowhere to go on import.
- **Finding media.** Media search matches the filename, storage key and ID, not alt text or captions, which makes a 100,000-image WordPress migration hard to search ([#4633](https://github.com/emdash-cms/emdash/discussions/4633)). The content list keeps its filters in component state, so a filtered view can't be linked to, and nothing can be saved.
- **Agents.** The MCP server has seven media tools and no folder tools ([#4936](https://github.com/emdash-cms/emdash/discussions/4936)). `media_list` has no search or folder filter, and `media_update` can't move media. `ctx.media` can't choose a folder ([#4885](https://github.com/emdash-cms/emdash/issues/4885)). Reading media usage needs the `admin` token scope, so a scoped agent can't check whether a file is used before it reorganizes or deletes it.
- **Unsafe deletes.** `DELETE /_emdash/api/media/{id}`, `media_delete` and `ctx.media.delete` remove the row and the stored file at once, with no usage check and no undo.
- **No bulk operations on media.** The Media Library moves one item at a time. The content list's bulk bar sends one request per entry, five at a time, and `POST /_emdash/api/taxonomies/bulk-tag` adds terms to at most 50 entries and can't remove them.
- **No record of who changed what.** Core writes `audit_logs` rows only for plugin MCP tool calls and site transfers, and nothing reads them. REST writes report `source: "api"` whether they come from the admin or an API token, and the MCP route reports every caller as `clientId: "emdash-admin"`. [#1682](https://github.com/emdash-cms/emdash/issues/1682) asks for publishing audit and provenance "for humans, API clients, and agents", stored in the database.

### Prior art

- **One home, many labels.** Google Drive moved from files in several folders to one parent plus shortcuts in 2020, to reduce "confusion about how files are owned" ([announcement](https://workspace.google.com/blog/product-announcements/simplifying-google-drives-folder-structure-and-sharing-models)). Cloudinary pairs one folder with many collections, AEM Assets pairs folders with tags and smart collections, DatoCMS pairs one upload collection with tags, and Payload 4 builds folders and tags on one hierarchy primitive ([payloadcms/payload#19296](https://github.com/payloadcms/payload/pull/19296)).
- **Folders apart from URLs.** Cloudinary's dynamic folders decouple an asset's folder from its public ID and URL, after fixed folders made renaming impossible ([folder modes](https://cloudinary.com/documentation/folder_modes)). EmDash folders already work this way.
- **One vocabulary for entries and assets.** Contentful applies tags and taxonomy concepts to both ([changelog](https://www.contentful.com/developers/changelog/taxonomy-assign-taxonomy-concepts-to-media-assets/)). WordPress's most installed media organizers, FileBird and Real Media Library, use virtual folders; Enhanced Media Library applies taxonomies to attachments.
- **Folder deletes.** Folder deletes that cascade to files, or that behave differently in the app and the API, have caused bugs in Strapi, Craft, Directus and Payload, and an open Payload pull request makes moving contents to the parent the default ([payloadcms/payload#19282](https://github.com/payloadcms/payload/pull/19282)).
- **Agent tools.** Strapi's MCP server previews deletes by default (`dryRun: true`) but has no trash and doesn't check usage ([docs](https://docs.strapi.io/cms/features/strapi-mcp-server)). Sanity's Media Library MCP writes agent edits as drafts and has no delete ([docs](https://www.sanity.io/docs/media-library/mcp)).
- **Attribution and suggestions.** GitHub's audit log records `actor_is_agent` and the user who started the agent ([docs](https://docs.github.com/en/copilot/reference/agentic-audit-log-events)). Gemini's Drive classification never overwrites a label a person applied or accepted ([post](https://workspaceupdates.googleblog.com/2026/11/gemini-powered-data-classification-in-Google-Drive-is-now-generally-available.html)), and Linear marks every value its triage suggested or applied ([docs](https://linear.app/docs/triage-intelligence)).

## Example

Ana (Editor role) has 4,000 images imported from WordPress, all in the Main library. She connects her MCP client, Studio Assistant, to her account and grants it `media:read`, `media:write`, `media:suggest` and `content:read`.

She asks the agent to file the event photos. It creates **Events** and, inside it, **2026**, finds images whose filename or caption mentions the conference with `media_list`, and calls `media_bulk` with `op: "move"`. The preview lists 209 items, all `ready`. The agent applies the move under batch `01JF…`. The 209 images keep their URLs, and the pages that show them don't change.

The agent then tags the photos with the **Product line** terms Ana's site already has, and suggests alt text for the 140 images without any. In the Media Library, **Needs review** shows 140 suggestions. Ana accepts 131, edits 6 and rejects 3.

Kai (Editor role) notices that 12 photos from another event were filed under **2026**. Kai opens the batch from an image's **Activity** tab, sees that it was made "by Ana through Studio Assistant (MCP)", and reverts it. The revert moves the 209 images back unless someone has moved them since, and records the revert as a batch of its own. Ana moves the 197 correct ones again.

The site has `mediaTrash` on. The agent trashes 30 images that the usage index reports as unused. A month later Maya, the site's Admin, empties the trash. Kai has meanwhile restored an older revision of a page that shows one of the images, so the preview reports that image `blocked` with `in_use`, and Maya leaves it in the trash.

## Goals

- **Nested folders** that can be created, renamed, moved and deleted without changing a media item's ID, storage key, URL, usage records or terms, and without deleting files.
- **Labels:** any taxonomy can apply to media, with term assignment in the admin, the API, MCP and plugins, filtering in the library and the picker, and a template helper that lists media by term.
- **Recoverable deletes:** on sites with `mediaTrash` on, deleted media stays restorable, and served at its URL, until someone with `media:delete_permanent` deletes it permanently. Permanently deleting media that is still used needs `force`.
- **One filter vocabulary** across the Media Library, the content lists, REST, MCP, the client and `ctx.media`. Admin filters live in the URL, and each user can save named views.
- **Bulk changes** of up to 100 items per call for media and entries, or 25 entries to publish or unpublish, with a preview by default, a result per item, and retries that are safe to repeat.
- **Attribution:** every organizing write records the user, the channel and the client, token or plugin. A batch can be reverted.
- **Review:** agents and plugins can propose media metadata without permission to change it, and people signed in to the admin decide on the proposals.
- **Agents** get every organizing operation the admin has, over MCP and REST, except permanent deletes over MCP and suggestion decisions. Plugins and the CLI get folders, terms, filters, trash and suggestions.
- **No new queries** on logged-out routes, and only additive changes in 1.x ([Compatibility](#compatibility-and-migration)).

## Non-goals

- A media item in more than one folder, or shortcuts.
- Folder paths in storage keys or URLs.
- Per-folder permissions. Resource-scoped roles ([#5085](https://github.com/emdash-cms/emdash/pull/5085)) can treat a folder as a resource later.
- Folders for content entries. An entry's home is its collection, and collections already group in the sidebar.
- Custom fields on media ([#4988](https://github.com/emdash-cms/emdash/discussions/4988)).
- Built-in AI models, auto-tagging or alt-text generation. Plugins and agents provide them through suggestions.
- Suggestions for content fields. Drafts, revisions and editorial comments cover agent edits to entries.
- Semantic, visual or full-text media search, and near-duplicate detection.
- Replacing files in place beyond today's JPEG, PNG and WebP replace route.
- Folders, trash and labels for external media providers.
- Emptying the trash automatically.
- Views shared between users. A view's URL can be shared.

## Detailed design

[Model](#model) defines the four parts. [Appendix A](#appendix-a-interfaces) holds the routes, tools, plugin methods, permissions and tables, and [Appendix B](#appendix-b-folder-keys-and-moves) the folder key and move rules.

### Current behavior

- **Folders.** `media_folders(id, name, name_key)` has a site-wide `UNIQUE(name_key)`, where `name_key` is the trimmed name, NFKC-normalized and lowercased. The folder list is paginated (at most 100 per page), ordered by `name_key` and searched on it. `media.folder_id` references `media_folders.id` with `ON DELETE SET NULL`, and deleting a folder relies on that foreign key to return its media to the Main library. Folder routes need `media:read` to read and `media:edit_any` (Editor) to write.
- **Media items.** `PUT /_emdash/api/media/{id}/replace` replaces a JPEG, PNG or WebP file in place. `PUT /_emdash/api/media/{id}` changes alt text, caption, dimensions, focal point and `folderId` under `media:edit_own` or `media:edit_any`. `DELETE` needs `media:delete_own` or `media:delete_any`, deletes the row, and deletes the stored file when no other row has its storage key. The usage index has no foreign key to `media`, so its rows stay behind.
- **Rendering.** Image, file, gallery, video and Portable Text values store a `MediaValue` with the storage key, and components build URLs from it without a query. The file route serves from storage and reads the `media` row only for a download filename. Byline avatars, the site logo, the favicon, `seo.defaultOgImage` and section previews join or look up `media` by ID.
- **Uploads.** Multipart and signed uploads take `folderId`. Deduplication by content hash is on by default and returns the existing item wherever it is filed. The admin turns it off when uploading into a folder, so each such upload creates a new item.
- **Usage.** The usage index counts uses in content (outside the content trash) and in the logo, favicon and default social image settings. It doesn't cover byline avatars, section previews, widgets, menus, per-entry SEO images or plugin storage. Counts are returned only when coverage is `complete` and the caller has `content:read_drafts`, and token callers also need the `admin` scope.
- **Plugins and sandboxes.** `ctx.media` lists without folder or search filters. The Cloudflare and workerd sandbox bridges insert and delete `media` rows with their own SQL.
- **Site transfer** exports `media_folders` and `media`, requires both to be empty on import, and checks `nameKey` as a site-wide unique key.

### Model

| Part   | What it answers                         | Cardinality per media item | Stored in                                             |
| ------ | --------------------------------------- | -------------------------- | ----------------------------------------------------- |
| Folder | Where is it filed?                      | zero or one                | `media.folder_id`, `media_folders.parent_id`          |
| Term   | What is it about?                       | any number per taxonomy    | `content_taxonomies` rows with `collection = 'media'` |
| View   | Which items does this question match?   | computed                   | the URL, or a saved view                              |
| Change | Who changed what, and can it be undone? | one row per write          | `audit_logs`, `_emdash_suggestions`                   |

Folders and terms apply to local media. Entries keep their collection as their home and use terms, views and changes.

### Folders

A folder has at most one parent, and `media_folders.parent_id` is null for a top-level folder. The Main library is the root: media with a null `folder_id` is in it, and the API keeps `"unfiled"` as its name.

- **Names** are unique among siblings, compared by their NFKC-normalized, lowercased form. Names can't contain control characters (U+0000–U+001F, U+007F). Nesting is at most 10 levels deep.
- **Keys.** The site-wide `UNIQUE(name_key)` stays. `name_key` becomes the normalized name for a top-level folder and the parent ID, U+001F and the normalized name for a child folder. Existing folders are all top-level, so their keys don't change ([Appendix B](#appendix-b-folder-keys-and-moves)). A new `name_norm` column holds the normalized name alone. Every create, rename and move writes `name_norm` from `name`. Renames build the key in SQL from the row's current `parent_id`, and moves match on the `name` they read, so a concurrent rename or move can't leave a name and key that disagree.
- **Listing.** `GET /_emdash/api/media/folders` without `parentId` keeps paging through every folder, as today. `parentId=root` lists top-level folders and `parentId={id}` a folder's children. Lists are ordered and searched by `name_norm` (falling back to `name_key` while it's null), with an index on `(parent_id, name_norm)`, and cursors encode `name_norm`. Cursors issued before the upgrade stay valid for top-level folders, whose keys equal their normalized names. `parentId=root` also lists orphaned folders, whose parent older code deleted during a rolling deploy, and the hourly system cleanup moves them to the top level; an orphan whose name clashes with a top-level folder stays where it is and is logged with the `[media-folders]` prefix. Each item gains `parentId`, `folderCount` and `mediaCount`, the number of direct child folders and of media items that aren't in the trash, computed in the list query. With `q`, the list searches every folder and each item adds `path`, its ancestors from the top.
- **Reading.** `GET /_emdash/api/media/folders/{id}` adds `parentId`, the counts and `path`.
- **Creating and moving.** `POST` takes an optional `parentId`. `PUT` takes `name`, `parentId` or both, in one statement. A move into the folder itself or one of its descendants is refused with `FOLDER_CYCLE`, a create or move past the depth limit with `FOLDER_TOO_DEEP`, a missing parent with `NOT_FOUND`, and a sibling name clash with `CONFLICT`. Each create and move checks its parent, depth and cycle in the same statement as the write on SQLite and D1, and under a transaction-scoped advisory lock on PostgreSQL ([Appendix B](#appendix-b-folder-keys-and-moves)).
- **Deleting** a folder moves its media and its child folders to its parent, then deletes the row. A child folder whose name clashes with one already in the parent makes the delete fail with `CONFLICT`, naming the clashing folders, before anything moves. Files, IDs, storage keys, URLs, usage records and terms don't change. The moves and the delete run in one D1 batch or one PostgreSQL or SQLite transaction, and each statement checks that the folder still has the parent the delete read, so a concurrent move or delete makes the batch change nothing and the delete is retried. Media added to the folder by older code during a rolling deploy still goes to the Main library through the foreign key.
- **Media listing** takes `includeSubfolders=1` with a `folderId`, which matches media in that folder and every folder below it through a recursive common table expression in the list query.
- **Permissions** don't change: `media:edit_any` creates, renames, moves and deletes folders, and moving a media item needs `media:edit_own` or `media:edit_any` on that item.
- **Uploads into a folder** keep today's behavior: the admin skips deduplication when uploading into a folder. Whether it should deduplicate library-wide is an [open question](#open-questions).

### Trash

A trashed item no longer shows when people browse media, and the pages and settings that already use it keep showing it.

- **Option.** The trash is on when the integration sets `mediaTrash: true`, as `coEditing` is turned on. With it off, deleting media works as today. The next major version turns it on by default.
- **Columns.** `media.deleted_at` and `media.deleted_by`, both nullable. `deleted_by` is the acting user, or null when a plugin acts outside a request; the activity row names the plugin.
- **Trashing.** With the trash on, `DELETE /_emdash/api/media/{id}`, `media_delete`, `ctx.media.delete`, the client's `mediaDelete` and `emdash media delete` set `deleted_at` and `deleted_by` on a ready item and keep the row, the file, its folder, its terms and its usage records. Deleting a pending or failed upload stays permanent, as today. Permissions are `media:delete_own` and `media:delete_any`, as today. The response stays `{ deleted: true, storageDeleted: false }`, with `trashed: true` added.
- **Restoring.** `POST /_emdash/api/media/{id}/restore` clears both columns under `media:edit_own` or `media:edit_any`, as restoring an entry needs its edit permissions. If its folder was deleted meanwhile, the item is already in that folder's parent or the Main library.
- **Browsing.** Media lists, the picker, search, `media_list`, `ctx.media.list` and `getMediaByTerm` skip trashed items. `trashed=1` lists only trashed items, newest first by `deleted_at`, limited to the items the caller could restore: their own with `media:edit_own`, every item with `media:edit_any`. A caller with neither gets `FORBIDDEN` (403), as the content trash does.
- **Changes while trashed.** A trashed item can't be edited, replaced, moved, given terms or suggestions until it is restored, including through `ctx.media.updateMetadata`. Single-item routes return `MEDIA_TRASHED` (409), and bulk operations report it `blocked` with `reason: "trashed"`. Saving content that references a trashed item by ID is allowed, because the item still exists and is served, and the usage index counts the reference.
- **References.** Reads by ID (`GET /_emdash/api/media/{id}`, `media_get`, `ctx.media.get`) return a trashed item with `deletedAt` set. Rendering keeps working: content values carry the storage key, the file route and the plugin asset route serve trashed items, and byline avatars, site settings and section previews keep their joins without a `deleted_at` condition.
- **Permanent deletes.** `DELETE /_emdash/api/media/{id}/permanent` and the `deletePermanent` bulk operation delete the row, its term assignments, its suggestions and the stored file, as today's delete does. They need the new `media:delete_permanent` permission (Admin, as `content:delete_permanent` is) and token scope. MCP has no tool for them.
- **Usage checks.** A permanent delete is refused with `MEDIA_IN_USE` when the usage index counts a use in a live or trashed entry or in the site logo, favicon or default social image, a byline uses the item as its avatar, or a section uses it as its preview. When usage coverage isn't `complete`, the preview reports `usage: "unknown"`. Older revisions aren't checked: restoring a revision that shows a permanently deleted item shows it as missing, as it does today. Widgets, menus, per-entry SEO images and plugin storage aren't checked either, and the admin's confirmation dialog says so. The trash migration adds indexes on `_emdash_bylines.avatar_media_id` and `_emdash_sections.preview_media_id`, which the check and the `usage` filter look up.
- **Forcing.** `force: true` deletes an item whose usage is unknown or in use, for example to take down a file that must stop being served. The admin lists the known uses first and warns that they will show the item as missing.
- **Emptying the trash** in the admin permanently deletes trashed items in batches of 100 through the bulk endpoint. Nothing is deleted automatically.
- **Deduplication** skips trashed items, so uploading the same bytes again creates a new item.
- **Sandbox bridges.** The workerd and Cloudflare bridges call shared core media functions instead of their own `INSERT` and `DELETE` statements. The Cloudflare bridge runs in its own isolate without the runtime, so its props carry `mediaTrash`, and every bridge media write checks the site write fence.

### Terms on media

A taxonomy applies to media when its definition's `collections` includes `"media"`. `media` is a reserved collection slug, so it can't name a collection.

- **Definitions.** Taxonomy validation accepts `"media"` beside existing collection slugs, in `_emdash_taxonomy_defs` and `_emdash_taxonomy_def_groups`. Taxonomy reads that today keep only slugs found in `_emdash_collections` also keep `"media"`. An older admin that saves a taxonomy during a rolling deploy drops it, and the taxonomy stops applying to media until it's saved again. The taxonomy settings screen lists **Media Library** among the places a taxonomy applies to. Term counts keep counting entries only, and term-count cache namespaces skip `"media"`.
- **Assignments** are `content_taxonomies` rows with `collection = 'media'`, `entry_id` = the media ID and `taxonomy_id` = the term's translation group. Media isn't localized, so one assignment applies in every locale. Deleting a term or a definition removes media rows as it removes entry rows. Permanently deleting media removes its rows, and trashing keeps them.
- **Reading and writing.** `GET /_emdash/api/media/{id}/terms/{taxonomy}` and `POST` mirror the entry terms routes, with the same `{ termIds, expected? }` body and `LIST_CONFLICT` on a stale `expected`. MCP and plugins take term slugs and replace the item's terms in that taxonomy without `expected`. Writes need `media:edit_own` or `media:edit_any` on the item, and the taxonomy must apply to media, or the request fails with `VALIDATION_ERROR`. `GET /_emdash/api/media/{id}` returns the item's terms by taxonomy.
- **Templates.** `getMediaItems(options)` lists media with the template filters of [Views](#views), and `getMediaByTerm(taxonomy, slug, options)` lists one term's media, as `getEntriesByTerm` lists entries. Both skip trashed items, are wrapped in `requestCached`, and run the list query plus, when terms are named, one term lookup first, as the accepted plan resolves slugs. The list query starts from `content_taxonomies` through `idx_content_taxonomies_group_lookup` for the first taxonomy and checks the others with `EXISTS`, as the loader does, so a narrow term doesn't scan the media table.
- **Imports.** The WordPress importer assigns an attachment's terms when the WXR item lists them and a taxonomy with the same name applies to media. The WXR parser drops attachment categories today, so the terms slice keeps them.

Creating terms still needs `taxonomies:manage`.

### Views

The Media Library and each content list use one filter vocabulary, with the same names in the REST query string, MCP tool arguments, the client and the admin URL. `ctx.media.list` takes the same names, without `authorId`, `usage` and `suggestions`, and with `trashed` only under `media:write`. A view is a query string.

- **Media filters:**
  - `folderId`: a folder ID, or `"unfiled"` for the Main library.
  - `includeSubfolders`: with `folderId`, also match every folder below it.
  - `termFilters`: the JSON object of the [accepted term filter plan](content-list-term-filters.md), keyed by taxonomy name. It has the same semantics and limits: OR within a taxonomy, AND across taxonomies, exact terms. A taxonomy that doesn't apply to media is a `VALIDATION_ERROR`.
  - `q`: a case-insensitive substring of the filename, storage key, ID, alt text or caption.
  - `mimeType`: as today.
  - `authorId`: the uploader.
  - `usage`: `used` or `unused`. It counts the same references as the [usage check](#trash) on permanent deletes: live and trashed entries, the site settings, bylines and sections. It needs the `content:read_drafts` permission and, for tokens, the `content:read` scope, and fails with `USAGE_NOT_READY` (409) while coverage isn't `complete`. An item can match `usage=used` while its `includeUsage` count, which counts live entries and site settings only, is 0.
  - `missingAlt`: images whose alt text is empty or missing.
  - `trashed`: only trashed items the caller could restore.
  - `suggestions`: `pending` matches items the caller can edit that have pending [suggestions](#suggestions).
  - `orderBy`: `createdAt` (default), `filename` or `size`, with `order` `asc` or `desc`.
- **Content filters** are `contentListQuery` as today, plus `termFilters` from the accepted plan. MCP `content_list` accepts every `contentListQuery` parameter.
- **Template filters** for `getMediaItems` are `folderId`, `includeSubfolders`, `termFilters` and `mimeType`.
- **The admin URL** holds every filter of the Media Library and the content list, so reloading, the back button and a shared link restore the view. The query string uses the REST names, so the URL and the API agree. The Media Library reads today's `?folder=` and replaces it with `?folderId=`, so existing links keep working.
- **Saved views** are named query strings per user and per surface (`media` or `content:{collection}`), in a new `_emdash_saved_views` table. A user has at most 50 per surface, and a query string has at most 8,192 characters. They are read and written through `/_emdash/api/views` by their owner. `users.data` doesn't hold them, because the auth middleware parses it on every authenticated request.
- **Links for people.** `media_list` and `content_list` results include `adminUrl`, the admin URL of the same view, so an agent can hand its result to a person.

### Bulk changes

`POST /_emdash/api/media/bulk` and `POST /_emdash/api/content/{collection}/bulk` take `{ op, ids, apply, batchId?, ...op parameters }`. Like `trash` and `authors`, the content path takes the place of an entry with the slug `bulk`, which stays reachable by ID.

| Resource | `op`                                                                     |
| -------- | ------------------------------------------------------------------------ |
| Media    | `move`, `addTerms`, `removeTerms`, `trash`, `restore`, `deletePermanent` |
| Entries  | `publish`, `unpublish`, `trash`, `restore`, `addTerms`, `removeTerms`    |

- **Limits.** `ids` holds 1 to 100 IDs, and 1 to 25 for the entry operations `publish` and `unpublish`, which run the full single-item publish path per entry: revisions, the search index and usage refresh. `addTerms` and `removeTerms` take a `taxonomy` and up to 64 term slugs.
- **Preview by default.** `apply` defaults to `false`, as on `bulk-tag`. The preview checks each item as the apply would and reports `ready`, `unchanged`, `denied`, `not_found` or `blocked` (with a `reason` such as `in_use`, `usage_unknown`, `locked` or `folder_not_found`), the item's current and resulting values, and, for `trash` and `deletePermanent`, its usage. A preview runs no plugin hooks, so a policy hook can still block an item the preview reported `ready`. Nothing is stored between preview and apply.
- **Applying** uses the same validation, permission rules, entry locks, cache invalidation and activity record as the single-item route, and reports `applied`, `unchanged`, `denied`, `not_found`, `blocked` or `failed` for each one. It reads the items in one query per chunk and checks permissions in memory. Then, for each item in turn, it runs the `before` hooks (`content:beforePublish`, `content:beforeUnpublish`, `content:beforeDelete`), reports a cancel as `blocked` with `reason: "policy_rejected"`, writes the change with its activity row in one D1 batch or transaction, and runs the `after` hooks. Items are independent, so one failure doesn't undo the others. Locked entries are `blocked` with `locked`; bulk has no lock override. `addTerms` and `removeTerms` on entries follow the single-item terms route, so a Contributor can change terms on their own drafts.
- **Retries are safe.** Every operation sets a state rather than toggling it, so repeating an apply reports `unchanged` for items already changed. No idempotency key is needed.
- **Batches.** An apply takes a `batchId` the caller chooses, a ULID, or the server assigns one and returns it. A `batchId` belongs to the user, channel and client that first used it, and later calls from the same three within an hour add to the batch, so a selection of more than 100 items is one batch, and a retry after a lost response joins the same batch. A malformed `batchId` is a `VALIDATION_ERROR` (400), one that belongs to someone else or another client is `FORBIDDEN` (403), and one older than an hour is `CONFLICT` (409).
- **Permissions.** The route needs the item permission for the operation, such as `media:edit_own` for `move`, `content:publish_own` for `publish`, or `content:edit_own` or `content:edit_own_drafts` for entry terms. Each item is then checked against its owner, and items the caller can't change are `denied`.
- **Admin.** The Media Library gains multi-select in grid and list views, with Shift for ranges, and a bulk bar. The content list's bulk bar sends one bulk request per 100 entries, or per 25 to publish or unpublish, instead of one request per entry. `POST /_emdash/api/taxonomies/bulk-tag` stays as it is.

### Activity

Every organizing write records one `audit_logs` row: the [actions in Appendix A](#activity-actions), for media, folders, media and entry terms, entry status changes and suggestions.

- **Who and through what.** `actor_id` is the user. New columns record `channel`, `client_id` and `batch_id`. `details` holds `before` and `after` for the fields that changed, and the token ID and OAuth client type when there is one.

  | `channel`       | When                                                    | `client_id`                            | Hook `origin.source` |
  | --------------- | ------------------------------------------------------- | -------------------------------------- | -------------------- |
  | `admin`         | Session cookie on REST                                  | none                                   | `api`                |
  | `visual-editor` | Session cookie on the visual editing routes             | none                                   | `visual-editor`      |
  | `cli`           | OAuth token of client type `cli` on REST                | the token's ID                         | `api`                |
  | `api`           | Any other token on REST                                 | the OAuth client ID, or the token's ID | `api`                |
  | `mcp`           | Any credential on the MCP endpoint                      | the OAuth client ID, or the token's ID | `mcp`                |
  | `plugin`        | Writes through a plugin's `ctx`, in or outside requests | the plugin ID                          | `plugin`             |
  | `scheduler`     | Scheduled publishing                                    | none                                   | `scheduler`          |
  | `system`        | Migrations, imports and cleanup                         | none                                   | `system`             |

- **Plumbing.** `resolveOAuthToken` also reads `client_id` and `client_type`, `locals` carries them beside `tokenId`, and the MCP route passes the real client ID instead of `"emdash-admin"`. The request context carries the channel, so handlers shared by REST, MCP and plugins record it without new parameters. A plugin's `ctx` sets `plugin` for its own writes even inside an admin request, and the Cloudflare sandbox bridge, which builds its own database connection, passes the plugin ID with each write. `details` keeps the token or client name at the time of the write, so activity still names a revoked token. Content save and delete hook events and `ContentStateChangeEvent` gain the `origin` that policy hooks already get, and MCP saves set `source: "mcp"`.
- **Atomicity.** The row is written with the change, in one transaction on SQLite and PostgreSQL and in one atomic batch on D1 (`executeAtomicBatchIfSupported`), so a change is never left unrecorded.
- **Reading.** `GET /_emdash/api/activity` filters by resource, batch, actor, channel and time, newest first, with cursor pagination. It needs the new `activity:read` permission (Editor) and token scope. It returns only the [actions in Appendix A](#activity-actions), never plugin tool or transfer rows, and never selects `actor_ip`. Activity rows store `timestamp` as an ISO 8601 string, as other core timestamps are, so `since` and `until` compare correctly; existing rows keep the database default format. The Media Library detail panel and each entry's editor show the item's activity, and a batch page shows a batch.
- **Reverting.** `POST /_emdash/api/activity/batches/{batchId}/revert` previews by default and takes `apply`, `cursor` and `revertBatchId`, 100 items per call. `revertBatchId` works like a bulk `batchId`, so a revert that takes several calls is one batch. For each item, it runs the inverse through the same handler as a single-item write, as a conditional update that matches the batch's `after` value: term reverts use the `expected` check of the terms route. It reports `blocked` with `changed_since` when the item has changed since, with `folder_not_found` or `term_not_found` when the folder or term it would restore is gone, and with `conflict`, `folder_cycle` or `folder_too_deep` when a folder revert would break the folder rules. Moves, term changes, alt text, captions, focal points, trash and restore, and folder renames and moves can be reverted. Reverting an entry trash restores the entry as the restore route does. Uploads, permanent deletes, folder creates and deletes, and publishing can't be reverted; publishing has revision history. Each reverted item records its own action, such as `media_move`, under the revert's batch, plus one `batch_revert` row naming the original batch, written by the first call that applies an item. A revert can itself be reverted, and reverting skips `batch_revert` rows.
- **Retention.** The hourly system cleanup deletes rows of the activity actions older than 180 days, 1,000 rows per run. Plugin tool and transfer rows keep today's behavior.

### Suggestions

A suggestion proposes a value for a media item's alt text, caption, folder or terms in one taxonomy, without changing the item.

- **Storage.** `_emdash_suggestions` holds the resource, field, taxonomy, proposed value, the value when it was suggested (`base`), status (`pending`, `accepted`, `rejected` or `superseded`), an optional note of up to 500 characters, and who suggested and decided it, with their channel and client ([Appendix A](#tables)). A new suggestion from the same client for the same field supersedes the pending one.
- **Creating.** `POST /_emdash/api/suggestions` (with `resourceType: "media"` and `resourceId`), `media_suggest` and `ctx.media.suggest` take any of `alt`, `caption`, `folderId`, `terms` (slugs by taxonomy) and `note`. They need the new `media:suggest` permission (Contributor) and token scope, which `media:write` implies. Values are validated as a direct write would be, and only existing terms can be suggested.
- **Deciding.** `POST /_emdash/api/suggestions/decide` takes up to 100 suggestion IDs, `accept` or `reject`, and optional edited values. Accepting writes the value through the normal update path under the decider's permissions and records the suggestion's ID and suggester in the activity row. Deciding needs edit permission on the item and a signed-in admin session: the route refuses API and OAuth tokens with `FORBIDDEN`, and MCP has no tool for it, so an agent can't accept its own suggestions with any credential. An agent with `media:write` can still change the item directly, which records an ordinary activity row.
- **Reading.** `GET /_emdash/api/suggestions` lists suggestions on items the caller can edit, and the caller's own. `pendingSuggestions` on `GET /_emdash/api/media/{id}` and `media_get` follows the same rule and is empty for other callers.
- **Reviewing.** `suggestions=pending` filters the Media Library to **Needs review**. The detail panel shows each pending suggestion beside the current value, and a value that changed after the suggestion shows both. Bulk accept and reject work on a selection.
- **Lifecycle.** Permanently deleting an item deletes its suggestions, and pending suggestions on trashed items don't show in **Needs review**.

### Agents, plugins and the CLI

MCP and REST get the organizing operations the admin has, except that MCP has no permanent delete and no surface but the admin decides suggestions.

- **MCP** adds folder, term, restore, usage, bulk, suggestion and activity tools, and extends `media_list`, `media_get`, `media_update` and `content_list` ([Appendix A](#mcp-tools)). The folder tools are the ones [Media Library folder management through MCP](https://github.com/emdash-cms/emdash/pull/4937) proposes, with `parentId`, `path` and counts added. Every media and taxonomy tool declares `readOnlyHint`, `destructiveHint` and, where it holds, `idempotentHint`. `media_delete` keeps its name; with the trash on, it moves the item to the trash and is registered as not destructive.
- **Usage for agents.** `media_usage`, `includeUsage` on `media_list` and the `usage` filter need the `media:read` and `content:read` scopes and the `content:read_drafts` permission, instead of the `admin` scope.
- **Plugins.** `ctx.media` gains folders, moves, terms, filters, trash, restore, permanent delete and suggestions ([Appendix A](#plugin-api)), under the existing `media:read` and `media:write` capabilities and two new ones, `media:suggest` and `media:delete_permanent`. `media:metadata:write` keeps exactly what it grants today; moves and terms need `media:write`. The new capabilities join `PluginCapability` and the declared-access mapping in `@emdash-cms/plugin-types`, `media:write` implies `media:suggest`, and a plugin that declares only `media:suggest` or `media:delete_permanent` gets `ctx.media` without reads unless it also declares `media:read`. With the trash on, `ctx.media.delete` trashes, and plugins that need a permanent delete must declare `media:delete_permanent`, which the admin shows at install like any capability. New hooks run after a media update, trash, restore and permanent delete, and every media hook event carries `actor` and `origin`. Plugin writes outside a request call `assertSiteWriteAllowed`.
- **The CLI** gains `emdash media folders` (`list`, `create`, `rename`, `move`, `delete`), `--folder` on `upload`, the media filters on `list`, `move`, `terms`, `restore` and `delete --permanent`. Bulk changes and activity stay in REST, MCP and the admin.
- **The client** gains a method for each new route.

### Admin

The Media Library and the media picker gain nested folders with breadcrumbs, a folder tree in the move dialog, filters for every media filter in [Views](#views), saved views, and term pickers in the detail panel. The Media Library also gains multi-select with a bulk bar, a Trash view, **Needs review**, and the detail panel's **Activity** tab. Content lists gain URL filters, term filters, saved views and the server-side bulk bar. An **Activity** page lists all activity for people with `activity:read`. The admin reads `mediaTrash` from the manifest, as it reads `coEditing`. New strings go through Lingui, layouts use logical properties, and the screens are checked in Arabic.

## Compatibility and migration

- **Migrations** are additive, forward-only and restartable after each statement ([Tables](#tables)). Each slice numbers its migration when it lands, in slice order:
  - `activity` adds `channel`, `client_id` and `batch_id` to `audit_logs`, with an index on `batch_id`.
  - `media_folder_nesting` adds `parent_id` and `name_norm` to `media_folders`, with an index on `(parent_id, name_norm)`, and backfills `name_norm` from `name_key`. `parent_id` has no foreign key, so no table is rebuilt; rebuilding `media_folders` on D1 would fire `ON DELETE SET NULL` and move every media item to the Main library.
  - `media_trash` adds `deleted_at` and `deleted_by` to `media`, with an index on `(deleted_at, created_at)`, and indexes `_emdash_bylines.avatar_media_id` and `_emdash_sections.preview_media_id` for the usage check.
  - `saved_views` and `suggestions` create their tables.
- **Deleting media in 1.x** works as today unless the site sets `mediaTrash: true`. With it on, REST, MCP, `ctx.media.delete`, the client and the CLI move media to the trash instead of freeing storage, `GET /_emdash/api/media/{id}` returns a trashed item with `deletedAt` set where it returned `404`, and plugins need `media:delete_permanent` to delete permanently. Lists, search and the picker behave as if the item were gone. The next major version turns the trash on by default, and its changeset gives the migration steps for API clients and plugins.
- **Everything else is additive.** Folder lists without `parentId` return every folder, as today. Folder items, media items and list results gain fields. `folderId: "unfiled"` keeps its meaning. Existing token scopes and plugin capabilities keep their meaning, and `media:write` also grants `media:suggest`.
- **Rolling deploys.** Older code lists nested folders as a flat list, shows trashed media in lists, and can leave a child folder's `parent_id` pointing at a folder it deleted. Newer code lists such orphans at the top level and the system cleanup moves them there ([Folders](#folders)), and it tolerates a null `name_norm`. A child folder that older code renames gets a top-level key and a stale `name_norm` until newer code renames or moves it.
- **Rolling back** to an older version keeps every row readable. Trashed media shows in lists again, nested folders show flat, and suggestions, saved views and activity columns are ignored.
- **Site transfer** adds three package features, `media_folder_tree`, `media_trash` and `media_terms`, which a package declares only when it uses them, so older EmDash versions refuse such packages by feature instead of failing on unknown fields. A `media_folder` record gains `parentId`, added to the topological parent properties and the folder's references, and the folder reader exports it with `parent_id` as its parent column. `nameKey` stays on the wire, so flat-folder packages still match the schema older versions read, and packages from older versions still import. `name_norm` becomes a derived column. Import computes `name_norm` and `name_key` from the folder's `name` and its remapped `parentId`, overriding the package's `nameKey`, and read-back verification compares against those values. The unique-key check normalizes `name` and pairs it with `parentId`. `media.deleted_by` is a principal reference, and the principal reader adds it as a source so a user who only trashed media is exported. `media.deleted_at` travels under `media_trash`. Under `media_terms`, taxonomy export keeps `"media"` in `collections` and import accepts it, and media term assignments get a `media_term` record kind, ordered after `media` and `term`, because the `content_term` export drops rows without an entry translation group. `_emdash_suggestions` and `_emdash_saved_views` aren't portable.
- **Accepted proposals.** This RFC amends [Filter the content list by taxonomy term](content-list-term-filters.md): `termFilters` also filters media, MCP `content_list`, `ctx.media.list` and `getMediaItems`, and the admin keeps content filters in the URL. [#4937](https://github.com/emdash-cms/emdash/pull/4937) is pending; if it merges first, this RFC's design PR amends `media-folders-mcp.md` with `parentId`, `path`, counts and trash.
- **Deprecations:** none. `bulk-tag` stays.

## Security and privacy

- **Authorization** stays per item. Bulk routes, revert and suggestion decisions check each item's owner with the same `_own` and `_any` permissions as the single-item routes. A token is limited to its scopes and its user's role.
- **Permanent deletes** need the `media:delete_permanent` permission (Admin, as `content:delete_permanent` is) and a token scope of the same name, which `media:write` doesn't imply. Media gets its own scope because a token with `media:write` would otherwise free files that live pages serve; content's permanent delete keeps `content:write`, as today. MCP has no tool for them, and `media_bulk` refuses `deletePermanent`.
- **Takedowns.** A trashed file is still served at its URL. To stop serving a file, an Admin deletes it permanently, with `force` when it's in use.
- **Suggestions.** A token with `media:read` and `media:suggest` can browse and suggest but not change media. Only a signed-in admin session decides suggestions, so no token can mark an agent's value as accepted by a person.
- **Activity** is readable with `activity:read` (Editor). It holds user and client IDs, changed metadata such as alt text, captions, folder names, and terms as translation groups with their slugs, and entry titles. The activity read path never returns `actor_ip`, which plugin tool rows fill, and returns only the actions this RFC records. Activity never holds tokens or file contents. Deleting a user keeps their rows, shown as a deleted user.
- **Client names.** OAuth clients register their own names, so a name such as "Studio Assistant" is what the client reported. The admin shows it beside the registered client ID and the user who authorized it.
- **Usage for tokens.** Lowering the usage requirement from the `admin` scope to `media:read` and `content:read` lets scoped tokens see the titles of drafts that use a file, which needs `content:read_drafts`, the same permission that reading drafts needs.
- **Untrusted input.** Folder names reject control characters. Filters keep the accepted plan's limits. Bulk calls take at most 100 IDs, or 25 entries to publish or unpublish. `batchId` must belong to the caller's user, channel and client. Saved view queries have at most 8,192 characters and are parsed with the same schemas as the API.
- **Write fences.** New REST write routes are fenced during a transfer import. Saved views and `POST /_emdash/api/suggestions` hold no portable data, so, like editorial threads, they are exempt and don't record a site write for a running export; `suggestions/decide` writes media and stays fenced. The bulk routes and revert check the fence themselves and record a site write only when `apply` is true, so previews work during an import. The content bulk route and revert also keep the media usage activation fence when they apply changes to entries. MCP write tools are fenced by the registration wrapper, so MCP previews and `media_suggest` stay fenced during an import.
- **Recursive queries** are bounded by the depth limit and the cycle check.

## Performance

- **Logged-out routes** run no new queries. Rendering reads stored media values, the file route doesn't filter on `deleted_at`, and the byline, settings and section joins don't change. `getMediaItems` and `getMediaByTerm` run only in templates that call them: the list query, plus a term lookup when terms are named.
- **The Media Library list** stays one list query, plus a count when paged. Term filters add one lookup that resolves slugs to term groups, and `usage` reads the coverage state and the site settings first. In the list query, `includeSubfolders` adds a recursive common table expression, term filters start from `content_taxonomies` as in [Terms on media](#terms-on-media), and `usage` adds `EXISTS` lookups on indexed columns that follow the usage check's rules. `q` over alt text and captions scans the media table, as filename search does today.
- **Folder lists** compute child and media counts with grouped subqueries in the list query.
- **Writes** add one `audit_logs` insert per changed item, in the same batch or transaction as the change. A bulk apply reads its items in one query per chunk and writes each item with its activity row in one batch, so it costs fewer queries than the same single-item calls.
- **Saved views** load once when a list opens. Keeping them out of `users.data` keeps the per-request auth parse unchanged.
- **Measurements** before acceptance cover the Media Library list with every filter at 100,000 media items on D1 and PostgreSQL, and the time and query count of a 100-item media bulk apply and a 25-entry bulk publish on Workers ([Acceptance gates](#acceptance-gates)).

## Failure handling

| Failure                                                                     | What happens                                                                                               |
| --------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| A bulk apply or revert is cut off, or its response is lost                  | Items already changed stay changed. Repeating the call reports them `unchanged` and finishes the rest.     |
| An item changes between preview and apply                                   | The apply checks it again and acts on its current state. The activity row has the real `before`.           |
| A folder delete fails                                                       | The batch or transaction rolls back, and the folder keeps its contents                                     |
| A folder moves, or its parent is deleted, while the folder is being deleted | The delete's guard makes it change nothing, and it reads again and retries                                 |
| A policy hook cancels an item in a bulk publish, unpublish or trash         | The item is `blocked` with `policy_rejected`, and the rest go ahead                                        |
| Two folder moves would make a cycle                                         | One statement on SQLite and D1, and the advisory lock on PostgreSQL, refuse the second with `FOLDER_CYCLE` |
| A folder is created under a parent that is being deleted                    | The create's `EXISTS` check, or the advisory lock on PostgreSQL, refuses it with `NOT_FOUND`               |
| A folder is renamed while it moves                                          | The move matches on the name it read, changes nothing, and is retried                                      |
| Storage deletion fails during a permanent delete                            | The row is gone, and the storage key stays in the existing cleanup queue, which retries                    |
| The activity insert fails                                                   | The change rolls back with it                                                                              |
| Usage coverage isn't complete                                               | `usage` filters fail with `USAGE_NOT_READY`, and permanent deletes need `force: true`                      |
| A trashed item is edited                                                    | The route returns `MEDIA_TRASHED`, and bulk operations report it `blocked` with `trashed`                  |
| A suggestion's item is permanently deleted                                  | Its suggestions are deleted with it                                                                        |

## Verification

- **Integration tests on SQLite, libSQL and PostgreSQL** (`describeEachDialect`): migrations upgrading a site with filed media and restarting after each statement; sibling-scoped names; listing with `includeSubfolders`; moves, cycles, the depth limit and deletes that reparent; trash on and off, restore, edits refused while trashed, permanent-delete checks including uses in trashed entries, and `force`; every bulk operation previewed, applied, repeated and partly denied, and a policy hook blocking a bulk publish; media terms and `termFilters`; activity rows for each channel and the read path never returning `actor_ip`; reverts with `changed_since`; suggestions created, superseded, accepted and rejected, and decisions refused for tokens; saved views.
- **workerd tests on D1:** the nesting migration on a database whose media are in folders leaves every `folder_id` unchanged, the cycle check runs in the move statement, a folder delete racing a move changes nothing, a change and its activity row commit in one batch, and a 100-item media bulk apply and a 25-entry bulk publish stay inside the per-request query limit.
- **MCP transport tests:** every new and extended tool, annotations, scope and role refusals, no permanent delete through `media_bulk`, and the real client ID in activity.
- **Plugin tests:** new `ctx.media` methods and capabilities, hook events with `actor` and `origin`, and sandbox bridges that trash instead of deleting.
- **Transfer tests:** a site with nested folders, trashed media and media terms exports and imports with remapped IDs, and an older version refuses the package by feature.
- **Playwright tests:** the [Example](#example) through the admin, multi-select with the keyboard and Shift, the Trash view and permanent-delete dialog, **Needs review**, a batch revert, a saved view restored from its URL, and Arabic.
- **Query-count snapshots** show no change on logged-out routes.

### Acceptance gates

- The nesting migration runs on D1 against a copy of a site with media in folders, and no item changes folder.
- Listing with `includeSubfolders` and the cycle-safe move work on SQLite, D1 and PostgreSQL, and two opposite concurrent moves on PostgreSQL never make a cycle.
- The Media Library list with every filter, a 100-item media bulk apply and a 25-entry bulk publish with their query counts, are measured at 100,000 media items on D1 and PostgreSQL, and the results are published in the design PR.

## Rollout and implementation

Each slice is one pull request that ships its feature end to end, with REST, the admin, MCP, plugins, the CLI, docs and changesets:

1. **Activity**, with the channel plumbing, hook origins, the Activity screens and retention, so every later slice records its writes.
2. **Nested folders**, with the MCP folder tools.
3. **Trash**, behind `mediaTrash`, with permanent deletes and the sandbox bridges.
4. **Terms on media**, with template helpers and WordPress import.
5. **Bulk changes** for media and entries, with multi-select and reverts.
6. **Views**, with the shared filters, URL state, saved views and `adminUrl`.
7. **Suggestions.**

Each slice is additive. Only the trash has an option, and turning it on by default waits for the next major version.

## Alternatives

- **Media in several folders, or shortcuts.** Google Drive moved away from several parents because ownership and inherited permissions became hard to follow. Terms give an item several labels without several homes.
- **Folder paths in storage keys and URLs.** A move would change URLs that pages, emails and printed codes hold, as Cloudinary's fixed folders did.
- **A tag system for media alone.** The site would have two vocabularies, and templates would query them differently. Contentful and Payload 4 moved to one.
- **Custom fields on media first** ([#4988](https://github.com/emdash-cms/emdash/discussions/4988)). Fields describe an item; terms let people browse and filter by shared values.
- **Rebuilding `media_folders` with `UNIQUE(parent_id, name_key)`.** On D1, dropping the old table fires `ON DELETE SET NULL` and moves every media item to the Main library.
- **Trash on by default in 1.x.** It changes what `DELETE` does for API clients, MCP agents and plugins, which needs a major version.
- **Stored plans,** where a preview returns a plan ID that apply executes. The plan would need storage and expiry, and the apply has to check every item again anyway.
- **A confirmed flag on every value,** instead of a suggestions table. Every write path would need to read and honor it, and agents with write access would still overwrite.
- **Activity in the audit-log plugin.** The plugin sees only the hooks it subscribes to and has no media update or delete hooks, and [#1682](https://github.com/emdash-cms/emdash/issues/1682) asks for the record in the database.
- **Long-running MCP tasks** for large bulk changes. Batches of 100 with a shared `batchId` keep each call short and need no task state.
- **Folders for entries,** as Payload offers. No discussion or issue asks for them, and collections and the sidebar already group entries.

## Drawbacks

- **Storage isn't freed on delete** when the trash is on. Sites that delete to save space need an Admin to empty the trash.
- **Agent safety is opt-in in 1.x.** Until the next major version, `media_delete` is permanent on sites that don't set `mediaTrash`.
- **Usage checks have gaps.** Older revisions, widgets, menus, per-entry SEO images and plugin storage aren't checked, and a site without usage coverage can only force a permanent delete.
- **Activity grows** by one row per changed item, for 180 days.
- **Media search scans the table** for alt text and captions, which slows on very large libraries.
- **Two kinds of folder key.** Code that reads `name_key` must use `name_norm` for display and search.
- **Bulk and single routes share rules but not code paths,** because bulk reads and writes in batches, so every new single-item rule needs a bulk test too.

## Open questions

- Should sites created from the EmDash templates turn `mediaTrash` on in 1.x?
- Should activity retention be configurable, and is 180 days the right default?
- Should uploads into a folder deduplicate library-wide and offer to move the existing item, instead of creating a copy?
- Is a depth limit of 10 right?
- Should Authors see the activity of their own media?

## Appendix A: Interfaces

### REST routes

Paths are under `/_emdash/api`. "Per item" means the route needs the permission for at least one item and checks each item's owner.

| Route                                             | Change                                                                             | Permission                                     | Token scope                                                    |
| ------------------------------------------------- | ---------------------------------------------------------------------------------- | ---------------------------------------------- | -------------------------------------------------------------- |
| `GET /media/folders`                              | `parentId` (`root` or an ID); items gain `parentId`, counts and, with `q`, `path`  | `media:read`                                   | `media:read`                                                   |
| `POST /media/folders`                             | optional `parentId`                                                                | `media:edit_any`                               | `media:write`                                                  |
| `GET /media/folders/{id}`                         | adds `parentId`, counts and `path`                                                 | `media:read`                                   | `media:read`                                                   |
| `PUT /media/folders/{id}`                         | `name`, `parentId` or both                                                         | `media:edit_any`                               | `media:write`                                                  |
| `DELETE /media/folders/{id}`                      | moves contents to the parent                                                       | `media:edit_any`                               | `media:write`                                                  |
| `GET /media`                                      | [media filters](#views); `usage`, `trashed` and `suggestions` add their own checks | `media:read`                                   | `media:read`                                                   |
| `GET /media/{id}`                                 | adds `path`, `deletedAt`, `terms` and `pendingSuggestions`                         | `media:read`                                   | `media:read`                                                   |
| `DELETE /media/{id}`                              | moves to the trash when `mediaTrash` is on                                         | `media:delete_own` or `media:delete_any`       | `media:write`                                                  |
| `POST /media/{id}/restore`                        | new                                                                                | `media:edit_own` or `media:edit_any`           | `media:write`                                                  |
| `DELETE /media/{id}/permanent`                    | new; `?force=true` for items in use or of unknown usage                            | `media:delete_permanent`                       | `media:write` and `media:delete_permanent`                     |
| `GET /media/{id}/terms/{taxonomy}`                | new                                                                                | `media:read`                                   | `media:read`                                                   |
| `POST /media/{id}/terms/{taxonomy}`               | new; `{ termIds, expected? }`                                                      | `media:edit_own` or `media:edit_any`           | `media:write`                                                  |
| `GET /media/{id}/usage`                           | scope requirement lowered                                                          | `media:read`, `content:read_drafts`            | `media:read`, `content:read` (was `admin`)                     |
| `POST /media/bulk`                                | new                                                                                | per item                                       | `media:write`; `deletePermanent` also `media:delete_permanent` |
| `POST /content/{collection}/bulk`                 | new                                                                                | per item                                       | `content:write`                                                |
| `POST /suggestions`                               | new; `{ resourceType: "media", resourceId, ... }`                                  | `media:suggest`                                | `media:suggest`                                                |
| `GET /suggestions`                                | new; `status`, `resourceId`, cursor; editable items and own                        | `media:suggest`                                | `media:read`                                                   |
| `POST /suggestions/decide`                        | new                                                                                | per item, `media:edit_own` or `media:edit_any` | none: admin session only                                       |
| `GET /activity`                                   | new                                                                                | `activity:read`                                | `activity:read`                                                |
| `POST /activity/batches/{batchId}/revert`         | new; `apply`, `cursor`, `revertBatchId`                                            | `activity:read`, then per item                 | `activity:read`, then each operation's scope                   |
| `GET`, `POST /views`; `PUT`, `DELETE /views/{id}` | new; own views only                                                                | signed in                                      | `admin`                                                        |

Scope rules gain `suggestions` (read: `media:read`, write: `media:suggest`) and `activity` (`activity:read`). The decide route refuses every token request itself. `views` has no rule, so tokens need `admin`, as for `/auth/me`. The existing `media` write rule requires `media:write` first, and the permanent-delete route and the bulk route then check `media:delete_permanent` themselves.

A bulk request and its result look like this:

```json
{
	"op": "move",
	"ids": ["01JEXAMPLEMEDIA1", "01JEXAMPLEMEDIA2"],
	"folderId": "01JEXAMPLEFOLDER",
	"apply": false
}
```

```json
{
	"op": "move",
	"applied": false,
	"items": [
		{
			"id": "01JEXAMPLEMEDIA1",
			"status": "ready",
			"before": { "folderId": null },
			"after": { "folderId": "01JEXAMPLEFOLDER" }
		},
		{ "id": "01JEXAMPLEMEDIA2", "status": "denied" }
	],
	"summary": { "ready": 1, "denied": 1 }
}
```

### MCP tools

| Tool                  | Arguments                                                                                                         | Scope and role                                      | Annotations                                                           |
| --------------------- | ----------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- | --------------------------------------------------------------------- |
| `media_folder_list`   | `parentId?`, `q?`, `limit?`, `cursor?`                                                                            | `media:read`                                        | read-only                                                             |
| `media_folder_get`    | `id`                                                                                                              | `media:read`                                        | read-only                                                             |
| `media_folder_create` | `name`, `parentId?`                                                                                               | `media:write`, Editor                               | not destructive                                                       |
| `media_folder_update` | `id`, `name?`, `parentId?`                                                                                        | `media:write`, Editor                               | not destructive, idempotent                                           |
| `media_folder_delete` | `id`                                                                                                              | `media:write`, Editor                               | destructive                                                           |
| `media_list`          | adds every [media filter](#views) and `includeUsage`, with the same per-filter checks; results add `adminUrl`     | `media:read`                                        | read-only                                                             |
| `media_get`           | `id`; adds `path`, `terms`, `deletedAt`, `pendingSuggestions`                                                     | `media:read`                                        | read-only                                                             |
| `media_upload`        | adds `folderId?`                                                                                                  | `media:write`, Contributor                          | not destructive                                                       |
| `media_update`        | adds `folderId?`, `focalX?`, `focalY?`                                                                            | `media:write`, owner                                | not destructive, idempotent                                           |
| `media_set_terms`     | `id`, `taxonomy`, `terms` (slugs)                                                                                 | `media:write`, owner                                | not destructive, idempotent                                           |
| `media_delete`        | `id`; moves to the trash when `mediaTrash` is on                                                                  | `media:write`, owner                                | not destructive and idempotent with the trash on, destructive without |
| `media_restore`       | `id`                                                                                                              | `media:write`, owner                                | not destructive, idempotent                                           |
| `media_usage`         | `id`, `cursor?`, `limit?`                                                                                         | `media:read`, `content:read`, `content:read_drafts` | read-only                                                             |
| `media_bulk`          | `op` (not `deletePermanent`), `ids`, `folderId?`, `taxonomy?`, `terms?`, `apply?`, `batchId?`                     | `media:write`, per item                             | not destructive, idempotent                                           |
| `media_suggest`       | `id`, `alt?`, `caption?`, `folderId?`, `terms?`, `note?`                                                          | `media:suggest`                                     | not destructive                                                       |
| `content_list`        | adds every `contentListQuery` parameter, `termFilters` included; results add `adminUrl`                           | `content:read`                                      | read-only                                                             |
| `content_bulk`        | `collection`, `op`, `ids` (at most 25 for `publish` and `unpublish`), `taxonomy?`, `terms?`, `apply?`, `batchId?` | `content:write`, per item                           | destructive                                                           |
| `activity_list`       | `resourceType?`, `resourceId?`, `batchId?`, `actorId?`, `channel?`, `since?`, `until?`, `cursor?`, `limit?`       | `activity:read`                                     | read-only                                                             |
| `activity_revert`     | `batchId`, `apply?`, `cursor?`, `revertBatchId?`                                                                  | `activity:read`, then each operation's scope        | not destructive                                                       |

`content_bulk` is destructive because `publish` and `unpublish` change the live site.

### Plugin API

```ts
interface MediaItem {
	// existing fields, including folderId, plus:
	deletedAt?: string | null;
}

interface MediaListOptions {
	limit?: number;
	cursor?: string;
	mimeType?: string;
	folderId?: string | null;
	includeSubfolders?: boolean;
	q?: string;
	termFilters?: Record<string, string[]>;
	missingAlt?: boolean;
	trashed?: boolean; // media:write
	orderBy?: "createdAt" | "filename" | "size";
	order?: "asc" | "desc";
}

interface MediaFolder {
	id: string;
	name: string;
	parentId: string | null;
	folderCount: number;
	mediaCount: number;
	path?: { id: string; name: string }[]; // from get(), and from list() with q
}

interface MediaFolderAccess {
	list(options?: {
		parentId?: string | null;
		q?: string;
		limit?: number;
		cursor?: string;
	}): Promise<PaginatedResult<MediaFolder>>;
	get(id: string): Promise<MediaFolder | null>;

	// media:write
	ensure?(path: string[]): Promise<MediaFolder>; // creates missing folders
	create?(name: string, options?: { parentId?: string | null }): Promise<MediaFolder>;
	update?(id: string, patch: { name?: string; parentId?: string | null }): Promise<MediaFolder>;
	delete?(id: string): Promise<boolean>; // moves contents to the parent
}

interface MediaAccess {
	// Existing methods, including readBytes and updateMetadata, are unchanged.

	// media:read
	get(id: string): Promise<MediaItem | null>; // returns trashed items with deletedAt
	list(options?: MediaListOptions): Promise<PaginatedResult<MediaItem>>;
	getTerms(id: string, taxonomy?: string): Promise<TaxonomyTermInfo[]>;
	folders: MediaFolderAccess;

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
	setTerms?(id: string, taxonomy: string, slugs: string[]): Promise<TaxonomyTermInfo[]>;
	delete?(id: string): Promise<boolean>; // moves to the trash when mediaTrash is on
	restore?(id: string): Promise<boolean>;

	// media:delete_permanent
	deletePermanent?(id: string, options?: { force?: boolean }): Promise<boolean>;

	// media:suggest
	suggest?(
		id: string,
		input: {
			alt?: string;
			caption?: string;
			folderId?: string | null;
			terms?: Record<string, string[]>;
			note?: string;
		},
	): Promise<{ suggestionIds: string[] }>;
}
```

### Hooks

| Hook                 | Event                                                                                   | Capability   |
| -------------------- | --------------------------------------------------------------------------------------- | ------------ |
| `media:afterUpload`  | adds `folderId`, `actor?` and `origin?`                                                 | `media:read` |
| `media:afterUpdate`  | `{ media, changes: { before, after }, actor?, origin? }`; covers moves and term changes | `media:read` |
| `media:afterTrash`   | `{ media, actor?, origin? }`                                                            | `media:read` |
| `media:afterRestore` | `{ media, actor?, origin? }`                                                            | `media:read` |
| `media:afterDelete`  | `{ media, permanent: true, actor?, origin? }`                                           | `media:read` |

`origin` is `ContentActionOrigin`, mapped from the activity channel as the [channel table](#activity) shows. `ContentHookEvent`, `ContentDeleteEvent` and `ContentStateChangeEvent` gain `origin`, and `ContentDeleteEvent` and `ContentStateChangeEvent` gain `actor`. All additions are optional fields.

### Permissions and scopes

| Name                     | Permission minimum role | Scope minimum role | Implied by             | Plugin capability |
| ------------------------ | ----------------------- | ------------------ | ---------------------- | ----------------- |
| `media:delete_permanent` | Admin                   | Admin              | `admin`                | yes               |
| `media:suggest`          | Contributor             | Contributor        | `media:write`, `admin` | yes               |
| `activity:read`          | Editor                  | Editor             | `admin`                | no                |

### Activity actions

`resource_type` is `media`, `media_folder`, `content` (with `details.collection`), `suggestion`, or `batch` (with the original batch ID as `resource_id`) for `batch_revert`. Actions follow the existing snake-case names:

- `media_upload`, `media_update`, `media_move`, `media_terms`, `media_trash`, `media_restore`, `media_delete_permanent`
- `media_folder_create`, `media_folder_rename`, `media_folder_move`, `media_folder_delete`
- `content_publish`, `content_unpublish`, `content_schedule`, `content_unschedule`, `content_trash`, `content_restore`, `content_delete_permanent`, `content_terms`
- `suggestion_create`, `suggestion_accept`, `suggestion_reject`
- `batch_revert`

### Tables

| Table                 | Change                                                                                                                                                                                                                                                                                                                                                              |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `media_folders`       | `parent_id TEXT NULL`, `name_norm TEXT NULL`; `idx_media_folders_parent_name (parent_id, name_norm)`                                                                                                                                                                                                                                                                |
| `media`               | `deleted_at TEXT NULL`, `deleted_by TEXT NULL`; `idx_media_deleted_created (deleted_at, created_at)`                                                                                                                                                                                                                                                                |
| `_emdash_bylines`     | `idx__emdash_bylines_avatar_media_id (avatar_media_id)`                                                                                                                                                                                                                                                                                                             |
| `_emdash_sections`    | `idx__emdash_sections_preview_media_id (preview_media_id)`                                                                                                                                                                                                                                                                                                          |
| `audit_logs`          | `channel TEXT NULL`, `client_id TEXT NULL`, `batch_id TEXT NULL`; `idx_audit_batch (batch_id)`                                                                                                                                                                                                                                                                      |
| `_emdash_suggestions` | `id` PK, `resource_type`, `resource_id`, `field` (`alt`, `caption`, `folder`, `terms`), `taxonomy`, `value` (JSON), `base` (JSON), `status`, `note`, `created_by`, `channel`, `client_id`, `created_at`, `decided_by`, `decided_at`; `idx__emdash_suggestions_resource (resource_type, resource_id, status)`, `idx__emdash_suggestions_status (status, created_at)` |
| `_emdash_saved_views` | `id` PK, `user_id` (references `users.id`, `ON DELETE CASCADE`), `surface`, `name`, `query`, `sort_order`, `created_at`, `updated_at`; `UNIQUE (user_id, surface, name)`                                                                                                                                                                                            |

## Appendix B: Folder keys and moves

**Keys.** For a folder with normalized name `n`:

- top-level: `name_key = n`
- child of `p`: `name_key = p || U+001F || n`

`name_norm = n` in both cases. Folder IDs are ULIDs and names can't contain U+001F, so a top-level key can't equal a child's. The site-wide `UNIQUE(name_key)` enforces sibling uniqueness.

Keys are computed in application code and bound as one parameter wherever the parent is known, because PostgreSQL can't pick a `||` operator for two untyped parameters. Where SQL joins a column to a parameter, the column fixes the type.

**Creates** under a parent are an `INSERT … SELECT` whose `WHERE` requires the parent to exist and its depth to be below 10, using the `ancestors` expression below.

**Renames** build the key from the row's current parent, with `:suffix` bound to U+001F followed by the normalized name:

```sql
UPDATE media_folders
SET name = :name,
    name_norm = :norm,
    name_key = CASE WHEN parent_id IS NULL THEN :norm ELSE parent_id || :suffix END
WHERE id = :id
```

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

A move to the top level sets `parent_id = NULL`, `name = :newName`, `name_norm = :norm` and `name_key = :norm` with the same name match; it can't make a cycle or deepen the tree. When no row changes, a follow-up read tells `NOT_FOUND`, `FOLDER_CYCLE`, `FOLDER_TOO_DEEP` and a concurrent rename apart, and a rename is retried. SQLite and D1 run each statement alone, so two moves can't both pass the check. On PostgreSQL, every folder create, move and delete runs in a transaction that first takes `pg_advisory_xact_lock` on a constant key for folder writes.

**Deletes** read the folder's `parent_id`, then refuse with `CONFLICT` when a child folder's `name_norm` matches a folder already in the target. Then one D1 batch, or one transaction on SQLite and PostgreSQL, runs three folder statements, plus the activity insert described below, each with a guard `G` that depends on what the read found:

| The read found                                | Target    | `G`                                                                         |
| --------------------------------------------- | --------- | --------------------------------------------------------------------------- |
| A top-level folder                            | none      | `EXISTS (SELECT 1 FROM media_folders WHERE id = :id AND parent_id IS NULL)` |
| A child of `:parent`, which exists            | `:parent` | the folder still has `parent_id = :parent`, and `:parent` still exists      |
| An orphan, whose parent `:dead` doesn't exist | none      | the folder still has `parent_id = :dead`, and `:dead` still doesn't exist   |

1. `UPDATE media SET folder_id = :target WHERE folder_id = :id AND G`
2. `UPDATE media_folders SET parent_id = :target, name_key = :prefix || COALESCE(name_norm, name_key) WHERE parent_id = :id AND G`, with `:prefix` bound to the target and U+001F, or `name_key = COALESCE(name_norm, name_key)` with `parent_id = NULL` when there is no target
3. `DELETE FROM media_folders WHERE id = :id AND G`

Statements bind null only for the target, never inside `G`, so PostgreSQL never infers the type of a lone null parameter. When `G` is false, nothing changes, and the delete reads again and retries once, then fails with `CONFLICT`, or with `NOT_FOUND` when the folder is gone. An orphan is deleted like a top-level folder, so its contents go to the top level. `name_norm` is null only on folders that older code created during a rolling deploy, which are top-level, so `COALESCE` yields the normalized name. A clash that appears after the check fails the unique key and rolls back the whole delete.

**Activity rows in folder batches.** On SQLite and PostgreSQL, the activity insert runs in the transaction after the write and is skipped when the write changed no row. A D1 batch can't branch on a row count, so its activity insert is an `INSERT INTO audit_logs … SELECT … WHERE` with the write's own guard, placed before the statement that would make the guard false: before the `DELETE` in a folder delete (with `G`), and before the `UPDATE` in a move or rename (with the `UPDATE`'s `WHERE` predicate). A create's activity insert follows the `INSERT` and matches the new folder's ID. A false guard writes neither the change nor its activity row, and a unique-key failure rolls back both. A move on D1 is therefore a batch of two statements, and the cycle check still runs in the same statement as the move.
