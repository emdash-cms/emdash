---
"emdash": minor
---

Updates how the REST API, MCP tools, the CLI, `EmDashClient`, plugin content actions, editorial comments and co-editing rooms find the entry named by an ID or slug, so every surface follows the same rules.

#### Calls that used to succeed and now fail

Three kinds of call that succeeded in earlier 1.x releases now fail:

- **Plugin content actions given a slug shared across locales.** `content.getVersioned()` and `content.getTrashedVersioned()` used to return the default locale's entry, and `content.publish()`, `unpublish()`, `schedule()`, `unschedule()` and `restore()` acted on it. They now throw an error with code `AMBIGUOUS_LOCALE`. Pass the entry's ID instead.
- **A new or changed slug with the form of an entry ID** (26 digits and capital letters). Creating or updating an entry with such a slug used to succeed. It now returns `VALIDATION_ERROR`. Choose a slug of another form; an entry that already holds one keeps it.
- **A write addressed by a value with the form of an entry ID that is only a slug.** The write used to fall back to the entry with that slug. It now returns `NOT_FOUND`. Address that entry by its ID.

#### Every write refuses a slug shared across locales

A write given a slug without a locale must name exactly one entry. When the slug exists in more than one locale, the write fails with `AMBIGUOUS_LOCALE` (400), as REST updates, deletes and publishes already did. Pass the locale (`?locale=fr`, `--locale fr`, or the `locale` tool argument) or use the entry's ID.

These writes used to pick the default locale's entry, and now refuse instead:

- Reference fields: the entry being saved. An entry it points at is refused only when the slug names more than one entry; a slug that translations of one entry share links to that entry.
- Joining an entry's co-editing room, and saving a recovery revision.
- Editorial comment threads: create, reply, resolve, delete.
- The plugin `content.publish`, `content.unpublish`, `content.schedule`, `content.unschedule` and `content.restore` actions. `content.getVersioned` and `content.getTrashedVersioned` now throw an error with code `AMBIGUOUS_LOCALE` instead of returning an entry. `content.getTrashedVersioned` and `content.restore` look only at trashed entries.
- A REST `PUT` with `status: "draft"`, which unpublishes the entry.
- Content handlers such as `handleContentUpdate()` called directly, without a prior lookup.

Restore and permanent delete still look among trashed entries first. When any trashed entry has the slug, only trashed entries count.

#### How IDs and slugs are matched

Without a locale, a value that matches an entry ID names that entry, including IDs that are not ULIDs, such as those a seed file assigns. Reads and writes, including `ContentRepository.findByIdOrSlug()`, used to prefer a slug match for such IDs.

With a locale, the order is: the entry with that ID in that locale, then the entry with that slug in that locale, then the entry with that ID in another locale. So `DELETE /_emdash/api/content/posts/home?locale=fr` acts on the French entry with the slug `home`, not on an English entry whose ID is `home`.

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

#### What should I do?

Before upgrading, check plugins, scripts and API clients that write to entries by slug on a site with more than one locale:

- Address entries by ID where you can. Plugin content actions take no locale, so pass an ID to `content.getVersioned()`, `getTrashedVersioned()`, `publish()`, `unpublish()`, `schedule()`, `unschedule()` and `restore()`.
- Otherwise pass the locale with the slug: `?locale=fr` on REST, `--locale fr` in the CLI, or the `locale` argument in MCP tools and `EmDashClient`.
- Handle `AMBIGUOUS_LOCALE` where a slug can exist in several locales.
- If an entry's slug has the form of an entry ID, address that entry by its ID for writes, or give it a new slug.
