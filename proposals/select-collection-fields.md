---
title: Select stored fields in collection lists
type: rfc
status: proposed
authors:
  - Kevin Kyburz (@swissky)
champion: null
sponsor: null
discussions: []
initiative: null
created: 2026-12-30
---

# Select stored fields in collection lists

## Summary

Add an optional `select` argument to `getEmDashCollection()` so a template can load a list of posts without fetching every article body. Calls that omit `select` keep their current results.

## Problem and user case

The [RSS feed in the Cloudflare demo](https://github.com/emdash-cms/emdash/blob/ac0af6d7192f49ea57b7ff7d67b2efe17ef14f54/demos/cloudflare/src/pages/rss.xml.ts#L11-L24) displays titles and excerpts. [Recent Posts](https://github.com/emdash-cms/emdash/blob/ac0af6d7192f49ea57b7ff7d67b2efe17ef14f54/packages/core/src/components/widgets/RecentPosts.astro#L27-L78) uses titles and optionally featured images. Both need dates and identifiers. Neither renders the Portable Text body, yet the loader retrieves it for every row.

## Example

A feed for a collection with stored `title` and `excerpt` fields can request both fields and use the publication date from entry metadata.

```ts
import { getEmDashCollection } from "emdash";

const { entries, error } = await getEmDashCollection("posts", {
	select: ["title", "excerpt"],
	locale: "en",
	orderBy: { published_at: "desc" },
	limit: 20,
});
if (error) throw error;

const items = entries.map(({ id, data }) => ({
	id,
	title: data.title,
	description: data.excerpt ?? "",
	published: data.publishedAt,
}));
```

## Goals

- Reduce the size of database results for templates that use a few fields.
- Keep entry identity, order, pagination, locale, visibility, bylines and taxonomy terms consistent with full lists.
- Let generated types catch access to an omitted field before deployment.

## Non-goals

Single-entry reads, search, reference traversal and database indexes stay unchanged. This proposal adds no admin control, migration or runtime dependency. The feed and widget illustrate demand. Adopting the option in either template is a separate change.

## Detailed design

### What the caller receives

| Selection              | Custom fields on `entry.data`                   |
| ---------------------- | ----------------------------------------------- |
| Omitted                | All fields returned today                       |
| `[]`                   | None                                            |
| `["title", "excerpt"]` | The two named fields, including any null values |

All three forms preserve the usual entry metadata, bylines and taxonomy terms. Naming these again has no effect. The order of field names and repeated names do not affect the result.

With generated collection types, an inline literal tuple narrows the returned data. A key that may be absent at runtime stays optional. Separately typed filters can declare `CollectionFilter<readonly ["title"]>`. The default `CollectionFilter` continues to describe full entries.

### How the loader reads a page

Normalize the selection before computing request and object-cache keys. Keep existing keys for full entries. Give each distinct selection its own key and reuse the existing invalidation rules.

For ordinary and taxonomy-filtered lists, fetch the requested columns, metadata and any extra sort value needed to build the next cursor. Retain that raw value for pagination without exposing an unrequested custom field. Use the existing schema lookup in the list statement to check storage and decode boolean fields. Apply the selection to the final data after resolving any draft revision.

## Compatibility and migration

Existing callers require no changes. A caller can remove `select` to return to full entries. Sites sharing templates across collections should check which fields exist before opting in. A template that calculates reading time from the article body still needs that body.

## Security and privacy

Validate slugs, qualify column identifiers and bind values. Check the field registry before returning selected values. An old column can outlive a reference field’s move to a relation. Preserve status, locale and deletion filters. Preview requests retain their current scope and bypass shared caching. Callers must continue to enforce access permissions.

## Performance

A Worker replayed SQL from the [prototype](https://github.com/swissky/emdash/commit/b3ad318769d1f1941d8e093d5b52896f0d5a6c15) against 1,000 synthetic posts on an isolated Cloudflare D1 database. The two English queries used the same filters and publication order. Both returned 20 posts plus one row to detect the next page.

| Query             | Serialized result | D1 rows read |
| ----------------- | ----------------: | -----------: |
| Full list         |     165,765 bytes |          206 |
| Title and excerpt |      30,325 bytes |          206 |

The measurement covers the UTF-8 size of the JSON database result. It does not establish a change in HTTP response size, time to first byte or PostgreSQL performance. The [local D1 test](https://github.com/swissky/emdash/blob/b3ad318769d1f1941d8e093d5b52896f0d5a6c15/packages/core/tests/workerd/list-projection-d1.test.ts) checks a separate dataset with a boolean field and verifies one list statement.

## Failure handling

Reject malformed selections. If the database reports a missing selected column, return an empty list and a `MissingSelectedFieldError` in `error`. Read relation-backed values with `getEmDashReferences()`. Empty results can skip field checks, so a successful empty list cannot validate a schema. Do not retry automatically with a full query. A failed selection followed by a full read adds a round trip on every uncached request.

## Verification

Compare full and selected lists on SQLite, PostgreSQL and local workerd D1. Verify matching IDs, cursor boundaries and ordering when the sort field is hidden. Exercise taxonomy filters, preview overlays, stale reference columns, missing fields and duplicate selections. Check cold and warm cache reads and invalidation after unpublishing. Type-check literal and dynamic selections.

Before changing a built-in template, compare rendered output on complete and partial schemas, including missing titles, excerpts and thumbnails. Check the logged-out query count when the page also requests a full list.

## Rollout and implementation

Ship the API, reference documentation, tests and a minor changeset together after design approval. Start with site templates whose schema is known. Evaluate the RSS feed and Recent Posts separately. Leave either unchanged if compatibility requires an extra query or a page loses cache reuse.

## Alternatives

Mapping full entries to smaller objects in JavaScript keeps the database cost. A private query for one widget could avoid the public API, but would need to preserve the same locale, revision and pagination behavior. That narrower change remains viable if the demand is limited to one widget.

## Drawbacks

Two components requesting different field sets can issue separate queries where both previously shared one result. Field validation also adds metadata to the query result. Small collections with narrow rows may see little benefit.

## Open questions

Should the public API guarantee the specific error name for a missing column? Which shared templates can rely on a stable set of fields across installations?
