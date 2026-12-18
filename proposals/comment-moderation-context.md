---
title: Show the entry and replies in comment moderation
type: feature-plan
status: proposed
authors:
  - Justin Avery (@justincavery)
discussion: null
initiative: null
created: 2026-12-13
---

# Show the entry and replies in comment moderation

## Problem and user case

A moderator sees a recommendation for a hosting service. It might answer a question about moving a blog, or it might advertise hosting under a post about stationery. The Comments inbox names the collection. Opening the comment adds a content ID and sometimes a parent ID. Neither tells the moderator what the visitor was reading or answering.

it’s great for computers, unhelpful for users

## Proposed behavior

Show the entry title alongside the collection in the Content column. On narrow screens, show it beneath the comment. The title opens the published entry in a new tab, leaving filters and selection in place.

For approved comments on published entries, add **View comment** in the detail panel. Link to the standard `#comment-{id}` anchor. Omit this link for replies unless the parent is also approved.

For example, Morgan asks about old links on _Building for the Long Term_. Samira replies with a suggestion about redirects. Morgan's comment is approved and Samira's is pending.

- The Pending tab shows _Building for the Long Term_ and “In reply to Morgan” on Samira's row. Open it to see Morgan's question above Samira's indented reply.
- In Approved, Morgan's row says “Has replies”. Opening it shows direct replies oldest first, including Samira's pending reply. Each preview shows the author, status, date and an excerpt.
- The panel's moderation controls apply to the selected comment. The confirmation for permanent deletion warns when deleting one or more comments would also delete their replies.

Count HTTP and HTTPS links in the full comment, including links beyond the inbox excerpt. Show the count when positive. Keep visitor URLs as plain text and leave any plugin moderation details available.

## Goals

- Let moderators judge relevance and follow the conversation without looking up IDs or switching status tabs.
- Keep the existing inbox order, search, filters, pagination and bulk selection.

## Non-goals

- Change visitor comments, private editorial threads, moderation decisions or the existing one-level reply model.
- Score spam, load third-party services or follow links supplied by visitors.

## Interfaces and compatibility

The authenticated comments list adds `entry`, `parent` and `hasReplies`. Use the collection's configured title field with the same fallbacks as the calendar. Resolve the specific translation by its content ID. Use the site's URL pattern, publication date, locale and base path for public links.

On the existing admin comment detail route, `?replies=1` adds a page of ten direct reply previews and a cursor when more exist. A preview contains at most 240 characters of comment text plus an ellipsis. Omit email, network identifiers and plugin metadata from previews. Keep the existing permissions and visitor-facing API.

Add a partial index on `(parent_id, created_at, id)` for replies. Existing comments and relationships stay intact. The query also works before the index is installed.

## Errors and edge cases

- For drafts and entries without a usable public URL, link to the editor and label the link **Open in editor**. Custom themes can omit comment anchors, so keep the entry link separate.
- If an entry is missing, hidden or in the trash, show “Entry unavailable”. Keep the IDs and moderation controls in the panel. Omit entry data unless the moderator can read both content and drafts.
- Match parents and replies by both collection and entry. If a parent is missing, say so. If a page fails, keep the selected comment and earlier replies visible and offer a retry.

## Running cost

Batch distinct entries on each inbox page. Fetch replies only when opening a parent or requesting another page. The partial index adds storage and one index write per new reply. No background job runs. In a local D1 replay with 2,000 replies, fetching the parent and first ten previews read 12 rows with the index and 4,001 without it.

## Verification

Test the worked example across status, search and page boundaries. Cover custom titles, translated URLs, drafts, unavailable entries, permissions, retry and deletion warnings. Verify keyboard focus and narrow screens in both text directions. Check that public responses stay unchanged and that a deep page of replies with identical timestamps uses the index. Run the migration twice against existing data on SQLite and PostgreSQL.
