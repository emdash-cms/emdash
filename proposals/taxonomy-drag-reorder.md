---
title: Drag-and-drop reordering for taxonomy terms
type: feature-plan
status: proposed
authors:
  - weblabo (@weblabo)
discussion: null
initiative: null
created: 2026-12-17
---

# Drag-and-drop reordering for taxonomy terms

## Problem and user case

In the admin taxonomy manager (`/_emdash/admin/taxonomies/:name`, such as categories and tags), terms can be manually ordered, but the current UI only exposes **Move up** and **Move down** inside each row's **Actions** dropdown menu. Moving a term across a long list requires opening the menu and clicking one step at a time, which is tedious for editors managing dozens of categories or tags.

Other list and tree editors in `@emdash-cms/admin` (such as `ContentTypeList`, `MenuTree`, and `BlockListField`) already use `@dnd-kit/core` and `@dnd-kit/sortable` with drag handles. Adding drag-and-drop reordering to `TaxonomyManager` brings the taxonomy UI in line with the rest of the admin without changing any backend APIs.

## Proposed behavior

Add a drag handle to reorderable rows in `TaxonomyManager` using `@dnd-kit/core` and `@dnd-kit/sortable`, wired to the existing `reorderTerms` endpoint (`POST /_emdash/api/taxonomies/:name/reorder`) and existing optimistic state helpers (`reorderWithinSlots` and `replaceSiblingGroup`).

For example, when viewing `/_emdash/admin/taxonomies/tag` with tags `Alpha`, `Beta`, `Gamma`, an editor can grab the drag handle on `Gamma` and drop it before `Alpha`. The table updates optimistically to `Gamma`, `Alpha`, `Beta` and sends a single `reorderTerms` request with the new sibling order.

- Reordering is scoped to siblings sharing the same `parentId` (`movable` group).
- Drag handles support pointer and keyboard sorting, paired with `useDragAnnouncements` for screen-reader announcements.
- The existing **Move up** and **Move down** items in the **Actions** menu remain available as a single-pointer alternative to dragging (WCAG 2.2 SC 2.5.7) so single-step menu actions and existing workflows continue to work.

## Goals

- Allow editors to reorder taxonomy terms within the same sibling group via drag-and-drop in one gesture.
- Reuse the existing `POST /_emdash/api/taxonomies/:name/reorder` endpoint and serialized mutation queue (`taxonomy-reorder:${taxonomyName}`).
- Preserve keyboard accessibility, screen-reader announcements, and existing **Move up** / **Move down** menu items.

## Non-goals

- Reparenting terms (dragging a term into a different parent or changing hierarchy depth) is out of scope; parent assignment remains in the term edit dialog.
- Adding drag reordering when a search filter is active.
- Changing any database schema, REST API contract, or public frontend sorting behavior.

## Interfaces and compatibility

None. This is a strictly additive admin UI enhancement built on the existing `reorderTerms` API.

## Errors and edge cases

- **Search filter active (`searchActive`)**: When the list is filtered, only a subset of terms is visible. Drag handles are hidden or disabled while searching, matching the current behavior of **Move up** / **Move down**.
- **Single-item or empty movable group (`movable.length <= 1`)**: Drag handles are omitted or disabled when there is nothing to reorder.
- **Stranded terms in multi-locale setups**: Terms whose parent has no translation in the active locale (`isStranded(term, parentId)`) belong to a parent group not shown in the current locale. When the drag-handle column is shown (at least one reorderable group exists in the table), their drag handle stays disabled with an accessible description explaining why, matching the current disabled state of **Move up** / **Move down**; if no group in the table is reorderable, the handle column itself is omitted.
- **Hierarchical terms (nested groups)**: Each `TermGroup` (siblings under the same `parentId`) uses its own `SortableContext` / scoped sorting so dragging a term cannot accidentally move it into a different parent group.
- **Failed reorder request**: If `reorderTerms` fails, the existing `reorderMutation` `onError` toast and `onSettled` query invalidation restore the server order.

## Verification

- Component tests in `packages/admin/tests/components/TaxonomyManager.test.tsx` (and layout tests if applicable) covering:
  - Drag-and-drop reordering within a flat list and within a nested sibling group calls `reorderTerms` with the expected `parentId` and `ids` order.
  - Dragging is disabled/hidden when `searchActive` is true, when `movable.length <= 1`, or when a term is stranded.
  - Cross-parent drops do not trigger invalid reorder payloads.
- Manual verification in `demos/simple` on desktop and narrow/mobile widths for both flat taxonomies (`tag`) and hierarchical taxonomies (`category`), using both pointer drag and keyboard sorting.
