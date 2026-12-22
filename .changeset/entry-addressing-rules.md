---
"emdash": minor
---

Updates how the REST API, MCP tools, the CLI, `EmDashClient`, plugin content actions, editorial comments and co-editing rooms find the entry named by an ID or slug, so every surface follows the same rules.

#### Every write refuses a slug shared across locales

A write given a slug without a locale must name exactly one entry. When the slug exists in more than one locale, the write fails with `AMBIGUOUS_LOCALE` (400), as REST updates, deletes and publishes already did. Pass the locale (`?locale=fr`, `--locale fr`, or the `locale` tool argument) or use the entry's ID.

These writes used to pick the default locale's entry, and now refuse instead:

- Reference fields: both the entry being saved and the entries it points at.
- Joining an entry's co-editing room, and saving a recovery revision.
- Editorial comment threads: create, reply, resolve, delete.
- The plugin `content.publish` and `content.restore` actions. `content.getVersioned` and `content.getTrashedVersioned` now throw an error with code `AMBIGUOUS_LOCALE` instead of returning an entry.
- A REST `PUT` with `status: "draft"`, which unpublishes the entry.
- Content handlers such as `handleContentUpdate()` called directly, without a prior lookup.

Restore and permanent delete still look among trashed entries first. When any trashed entry has the slug, only trashed entries count.

#### IDs win over slugs

A value that matches an entry ID always names that entry, including IDs that are not ULIDs, such as those a seed file assigns. Reads and writes, including `ContentRepository.findByIdOrSlug()`, used to prefer a slug match for such IDs.

A write given a value with the form of an entry ID (26 digits and capital letters) matches it as an ID only. Before, it fell back to an entry with that slug.

A new or changed slug can no longer have that form. Creating or updating an entry, staging a draft, restoring a revision, and saving a recovery revision all return `VALIDATION_ERROR` for such a slug. An entry that already holds one, live or staged in its draft, keeps it and can still be saved; address it by ID for writes. `ContentRepository.create()`, `update()`, `updateDraftAware()`, `restoreRevision()` and `restoreDraftRevision()` throw `EmDashValidationError` in the same cases.

#### Optional locale where it was missing

These now accept a locale for slug lookup:

- REST: `GET .../compare`, `GET .../translations`, `POST .../duplicate` and `GET .../terms/{taxonomy}` take `?locale=`.
- MCP: `content_compare`, `content_duplicate` and `content_translations` take `locale`.
- `EmDashClient`: `compare()`, `discardDraft()` and `translations()` take `{ locale }`.
- CLI: `emdash content translations` takes `--locale`.
- `getTranslations(collection, id, { locale })`.

The translations response includes `entryId`, the ID of the entry the request resolved to, and `EmDashClient.translations()` returns it. For users without draft access, translations requested by slug and locale are not found when that locale's entry is unpublished.

#### Seeds and imports

Seeded menu items that point at a translated entry now store its translation group, so each locale's menu links to that locale's version. Menu items stored by earlier seeds keep resolving.

The WordPress importers' skip-existing check now looks for the slug in the locale the post is imported into, instead of in any locale.

#### Deprecations

- `ContentRepository.findByIdOrSlug()`, `findByIdOrSlugIncludingTrashed()` and `findManyByIdOrSlug()` are deprecated. Pass an entry ID, or a slug with its locale, to `findById()`, `findBySlug()` and the related methods instead.
- The `refuseAmbiguousSlug` option of `handleContentGet()` and `handleContentGetIncludingTrashed()` is deprecated in favour of `access: "write"`.
