---
title: Media Library folder management through MCP
type: rfc
status: proposed
authors:
  - Ondřej Varga (@onvarga)
champion: Ondřej Varga (@onvarga)
sponsor: null
discussions:
  - https://github.com/emdash-cms/emdash/discussions/4936
initiative: null
created: 2026-11-16
---

# Media Library folder management through MCP

## Summary

Expose existing flat Media Library folders through five core Model Context Protocol (MCP) tools: `media_folder_list`, `media_folder_get`, `media_folder_create`, `media_folder_update`, and `media_folder_delete`. Add an optional `folderId` to `media_list` and `media_update` so clients can browse and organize existing media.

The tools use the existing folder handlers, validation, and permissions. Deleting a flat folder returns its media to the Main library and preserves the files and their references.

This is a proposed design, introduced in [Ideas Discussion #4936](https://github.com/emdash-cms/emdash/discussions/4936). Noah Pham [offered to sponsor the RFC](https://github.com/emdash-cms/emdash/pull/4937#issuecomment-7196419887). The order of review with [nested folders (#5366)](https://github.com/emdash-cms/emdash/pull/5366) remains open.

## Problem and user case

An EmDash site managed through the official MCP endpoint needs to group article images in Media Library folders. The admin and REST API support this workflow, but the MCP client cannot discover or manage the folders, filter media by folder, or change an item's folder.

A read-only inspection on 16 November 2026 found no folder tools in the site's complete `tools/list` response. The schemas for `media_list`, `media_update`, and `media_upload` had no `folderId`. The same gap exists in [the MCP server on 14 December 2026](https://github.com/emdash-cms/emdash/blob/79fb805a8e5ccc14b1af02c4de0f6ab7fef17780/packages/core/src/mcp/server.ts#L2754-L2929). [PR #2584](https://github.com/emdash-cms/emdash/pull/2584) explicitly excluded MCP from the original folder foundation.

The [folder handlers](https://github.com/emdash-cms/emdash/blob/8852f3faf825b9a43595f73aedf951fae4f22d1f/packages/core/src/api/handlers/media-folders.ts) already implement listing, lookup, creation, renaming, and deletion. This proposal exposes that behavior through MCP.

## Example

After this proposal is implemented, a client can create an Article images folder with the following tool name and arguments.

```json
{
	"name": "media_folder_create",
	"arguments": { "name": "Article images" }
}
```

The successful result contains `item.id` and `item.name`. The client passes that returned ID to `media_update` as `folderId`, together with the ID of an existing media item. It then calls `media_list` with that folder ID to verify the assignment. The media ID, storage key, and URL stay unchanged.

If `media_upload` returns `deduplicated: true`, the ID belongs to an existing item. Leave it in its current folder unless the user explicitly requests a move and has permission to move it.

To return the item to the Main library, the client sends `folderId: null` to `media_update`. Omitting `folderId` leaves its location unchanged.

## Goals

- Discover and manage the same shared flat folders available in the admin.
- Browse all media, the Main library, or one folder.
- Move existing media within the caller's current permissions.
- Preserve existing files, references, and API defaults.

## Non-goals

Bulk moves and external-provider folders are out of scope. The flat interface leaves nesting, CLI commands and direct uploads into a folder to [#5366](https://github.com/emdash-cms/emdash/pull/5366). On a flat installation `media_upload` keeps its existing content-hash deduplication behavior.

## Detailed design

The proposed tools return the existing handler payload through the standard MCP result wrapper.

| Tool                  | Arguments                       | Successful payload                       |
| --------------------- | ------------------------------- | ---------------------------------------- |
| `media_folder_list`   | Optional `limit`, `cursor`, `q` | `{ items: [{ id, name }], nextCursor? }` |
| `media_folder_get`    | `id`                            | `{ item: { id, name } }`                 |
| `media_folder_create` | `name`                          | `{ item: { id, name } }`                 |
| `media_folder_update` | `id`, `name`                    | `{ item: { id, name } }`                 |
| `media_folder_delete` | `id`                            | `{ deleted: true }`                      |

Reuse the existing folder input schemas and handlers. Folder IDs are strings of 1–64 characters. Names must contain 1–200 characters after trimming; the repository stores the trimmed name and enforces uniqueness using its existing NFKC and lowercase name key.

Folder listing defaults to 50 items, accepts an integer limit of 1–100, and returns a continuation cursor when needed. Search uses the existing normalized substring matching. Preserve the existing query and cursor validation, ordering, and escaping.

The two existing tools gain the following optional argument.

| Tool           | `folderId` value      | Meaning                                   |
| -------------- | --------------------- | ----------------------------------------- |
| `media_list`   | Omitted               | All media, preserving the current default |
| `media_list`   | `"unfiled"`           | Only Main library media                   |
| `media_list`   | Folder ID             | Only media in that folder                 |
| `media_update` | Omitted               | Preserve the current assignment           |
| `media_update` | `null` or `"unfiled"` | Return to the Main library                |
| `media_update` | Folder ID             | Assign the item to that folder            |

Normalize `"unfiled"` to `null` at the MCP boundary. Listing does not accept `null`, matching the REST query contract. A correctly shaped but missing folder ID produces an empty media list; assignment to a missing folder returns `NOT_FOUND`.

Use the existing runtime media methods for listing and updates, including their cache behavior. Register the folder handlers through the normal MCP registration wrapper so site-import write fencing and write accounting apply to folder mutations.

Set `readOnlyHint: true` on folder list/get. Set `readOnlyHint: false` on the three mutations, `destructiveHint: false` on create/update, and `destructiveHint: true` on delete. The delete description must state that it removes the folder and clears assignments while preserving media files. Do not advertise create as idempotent.

## Compatibility and migration

The interface is additive. Existing calls retain their defaults and result shapes. The existing `media_folders` table and `media.folder_id` relationship provide storage; no database migration is required.

Folders remain flat and shared. Removing a folder clears its assignments through the existing foreign-key behavior. Media IDs, storage keys, URLs, content references, and usage records remain intact.

Rollback removes the additional MCP interface while existing folders and assignments remain accessible in the admin and REST API. Clients discover support through `tools/list`; clients with tool allowlists need to enable the desired names and refresh their catalog after upgrade.

### Coordination with nested folders

The rules above describe a flat library. [#5366](https://github.com/emdash-cms/emdash/pull/5366) extends the same five tools and `folderId` arguments. Keep one registration per tool, one permission model and one reference for each supported version. The proposed order is to review this interface first. The [proposal process](./README.md#change-an-accepted-proposal) requires the later design PR to update any affected accepted proposal before merge.

- **If #4937 merges first**, #5366 amends this file in its design PR. If the flat tools have shipped, extend them in place. Otherwise implement them once with nesting.
- **If #5366 merges first**, withdraw #4937 if the accepted RFC covers the full interface. If anything is missing, narrow #4937 to those gaps and amend `nested-media-folders.md` in the same design PR before merging. Do not ship a flat implementation over a nested library.

For either order, the nested design governs the behavior of a nested library. These differences matter to a client upgrading from flat folders.

- **Discovery.** Without `parentId`, list all folders. Filter by `"root"` for top-level folders or an ID for direct children. Return `parentId`, `folderCount` and `mediaCount`. Add the ancestor `path` to search results and to get, create and update results. Names are unique among siblings, so select folders by ID. Order by normalized name and then ID. Carry both values in the cursor and use both to resume the list. Use `name_norm` when available and fall back to `name_key` during migration. With a page size of one, two folders named “Péče” under different parents must each appear exactly once.
- **Writes.** A create may specify a parent. An update takes a name, a parent or both. Omitting the parent keeps it on rename. Use `parentId: null` for the top level and reject `"root"` on writes. Preserve `FOLDER_CYCLE`, `FOLDER_TOO_DEEP`, `NOT_FOUND` and sibling `CONFLICT` errors.
- **Delete.** Move direct media and child folders to the deleted folder’s parent atomically. At the top level the media return to the Main library and children become top-level folders. A child-name collision returns `CONFLICT` and leaves everything in place. Update the destructive tool’s description and tests with this behavior.
- **Media.** Keep direct membership as the default. With `includeSubfolders` enabled, include descendants, so `"unfiled"` with that option spans the library. A move still uses the folder ID. Under #5366’s proposed upload rule, uploading to a named folder skips deduplication even when identical bytes already exist elsewhere. Test that the existing item stays put. An upload with no folder argument retains its existing default. The nested RFC still needs to settle how duplicates are handled, including an explicit `folderId: "unfiled"`.
- **Storage.** Nesting needs the additive migration and rolling-upgrade handling in #5366. Preserve existing assignments and test that top-level cursors issued before the upgrade still work. The no-migration statement above applies only to the flat interface.

## Security and privacy

Folder list/get require `media:read` and the existing media-read permission. Folder create/update/delete require `media:write` and `media:edit_any`, currently Editor or Admin. Folders have no per-user ownership.

Adding `folderId` to `media_update` preserves its scope, role, and ownership checks: Authors may move their own media; Editors may move any local media. A write scope alone does not grant the user's role additional permissions.

Folder names and search strings remain untrusted input. Reuse parameterized queries and existing validation. Return folder IDs and names, not additional media details. MCP exposes no new external-provider access or credential fields. Tool annotations describe effects; authorization stays enforced on the server.

## Performance

Each operation uses the existing folder or media query path and bounded pagination. Registering five tools increases the MCP catalog and schema construction work. Measure catalog size and representative initialization, list, and mutation requests during implementation; this proposal claims no measured performance improvement.

The change adds no queries to logged-out page rendering and moves no storage objects.

## Failure handling

Preserve the standard MCP error wrapper and handler error codes. Missing records return `NOT_FOUND`; invalid names and cursors retain their existing validation errors; normalized name collisions return `CONFLICT`. Unexpected database errors retain the operation-specific `MEDIA_FOLDER_*_ERROR` codes without exposing database details.

A multi-step create-and-move workflow is not atomic. If a move fails, retain the created folder and report the failed item. Clients reconcile an uncertain write by reading the relevant folder or media item before retrying. A repeated create can conflict, and a repeated delete can return `NOT_FOUND`.

Retain current concurrent-update behavior; this proposal adds no revisions or compare-and-swap semantics. If a folder disappears before assignment, the assignment fails rather than storing a dangling reference.

## Verification

Exercise the proposed behavior through the MCP transport and a real isolated database:

- Create, list, get, rename, and delete a folder; follow paginated and searched results.
- Reject invalid names and IDs; preserve normalized duplicate-name and invalid-cursor errors.
- Distinguish all media, Main library media, and a named folder.
- Preserve assignment when `folderId` is omitted; clear it with `null` or `"unfiled"`.
- Deny insufficient scopes and roles; permit Author moves only for owned media.
- Reject assignment to a missing folder and cover deletion racing with assignment.
- Delete a populated folder and verify intact media records, bytes, URLs, references, and usage records.
- Verify import write fencing and standard MCP error serialization.
- Repeat an upload of a file already assigned to a folder. Check that the existing ID is returned and its folder stays unchanged.
- Run unchanged legacy media calls to protect backwards compatibility.

Use the existing dialect test infrastructure for SQLite, PostgreSQL, and applicable D1/workerd checks. A manual admin check must show folder changes made through MCP after refresh. Validation in this design phase consists of source and live-schema inspection; these implementation tests have not been run.

## Rollout and implementation

After design acceptance, implement registration and argument forwarding with focused regression tests, update the MCP reference, and add the package changeset required for the additive API release. Existing folder schemas, handlers, and repositories remain the behavior owners.

No feature flag is proposed. Verify the released tool catalog and complete one folder lifecycle on a disposable site before enabling write tools in a production client's allowlist.

## Alternatives

The admin and REST API already support the workflow, but require an MCP client to switch interfaces. A site-specific plugin could expose equivalent tools, at the cost of duplicating a core interface and its authorization contract. Core MCP registration provides one documented interface for the existing feature.

A single tool with an `action` argument would mix read and write operations under one tool name and annotation. Separate tools allow clients to enable folder reads independently of folder mutations.

## Drawbacks

Five additional tools increase catalog size and maintenance work. MCP and REST must keep validation, permissions, and errors aligned. Clients still need separate calls for folder creation and media assignment.

## Open questions

- Confirm the review order with #5366 and record the sponsor once the order is agreed.
- Confirm the proposed public tool names and argument semantics before acceptance.
