---
title: Editor layout
type: rfc
status: proposed
authors:
  - Noah Pham (@khoinguyenpham04)
champion: Noah Pham (@khoinguyenpham04)
sponsor: null
discussions:
  - https://github.com/emdash-cms/emdash/discussions/XXX
created: 2026-11-30
---

# Editor layout

## Summary

Each collection gets an editor layout: a small setting that says which field is the summary, which is the cover, which is the body, and which fields show in the settings panel instead of on the page. Field names supply the defaults, so a collection that names its fields `content`, `excerpt` and `featured_image` needs no setting.

The content editor renders from that layout. The middle column reads like the entry: the title as a heading, the summary under it, a line with the entry's tags, bylines and publication date, the cover, then the body and the remaining fields. Fields sent to the settings panel, which [Customizable admin sidebars](customizable-admin-sidebars.md) calls the editor sidebar, show in a Details section there.

Admins set the layout in Content Types. Agents and scripts set it through the schema API, MCP, the CLI and seed files, and read back where every field shows. Each user's personal sidebar layout keeps working inside the layout the collection sets.

## Problem and user case

The content editor has two columns. The settings panel holds the entry's metadata: publishing, URL and language, ownership, bylines, translations, taxonomies, SEO, plugin panels, the outline and revisions. The middle column renders every schema field as a labelled control in schema order.

Writers get a form where they expect a page:

- The title is a boxed input with a "Title" label.
- In the default Posts collection, Excerpt is a text box below the body, although themes show it under the title.
- Who wrote the entry, when it was published and how it is tagged show only in the panel. With the panel closed, the page shows none of them.

Schema owners can't say that a field is metadata. A "Show on home page" switch, an external ID or a client name renders in the middle column next to the content.

The editor finds its special fields by name, in separate places. The body is a Portable Text field named `content` (`ContentEditor.tsx`, `editor-sections.ts`, `RevisionViewCanvas.tsx`). The cover treatment applies to a field named `featured_image` (`ContentEditor.tsx`, `RevisionFieldValue.tsx`). A collection whose body is named `body`, as the `emdash-cli` skill and the end-to-end fixtures name it, gets no outline and no document styling. A portfolio's `summary` field can't render as a summary.

Agents have little control over how a collection presents in the admin. No MCP tool writes a collection's `admin` settings, such as `listColumns`. The CLI has no command that updates a collection, so an agent working through the CLI can't set `titleField` either.

Other products solve the same problem with one layout per content type. Notion applies [one layout per database](https://www.notion.com/help/layouts) and keeps the title in a heading that can't be removed. Craft stores [one field layout per entry type](https://craftcms.com/docs/5.x/system/fields.html). Contentful keeps an [editor interface](https://www.contentful.com/developers/docs/extensibility/app-framework/editor-interfaces/) per content type, which its Management API reads and writes. WordPress has no admin screen for layout, and custom fields land in a meta box area [below the content](https://github.com/WordPress/gutenberg/issues/84587) where writers miss them.

The [prototype](https://emdash-editor-page-layout-prototype.gifted-market-6ca.workers.dev) shows the page with made-up content. It also shows in-page pickers and panel tabs, which separate feature plans cover.

## Example

The portfolio template's Projects collection has these fields, in order: `title`, `featured_image`, `summary`, `client`, `year`, `url`, `featured`, `content`, `gallery`.

With no setting, the conventions give the title, the cover (`featured_image`) and the body (`content`). The other six fields show on the page in field order, so `summary`, `client`, `year`, `url` and `featured` sit above the body.

An agent sets the layout through MCP:

```json title="schema_update_collection"
{
	"slug": "projects",
	"editorLayout": {
		"summary": "summary",
		"panel": ["client", "year", "url", "featured"]
	}
}
```

The same change from the CLI:

```bash
emdash schema update projects --editor-layout '{"summary":"summary","panel":["client","year","url","featured"]}'
```

The response, and any later `schema_get_collection`, carries the setting and the resolved layout:

```json
{
	"editorLayout": {
		"summary": "summary",
		"panel": ["client", "year", "url", "featured"]
	},
	"resolvedEditorLayout": {
		"title": { "field": "title", "source": "default" },
		"summary": { "field": "summary", "source": "explicit" },
		"cover": { "field": "featured_image", "source": "default" },
		"body": { "field": "content", "source": "default" },
		"page": ["content", "gallery"],
		"panel": ["client", "year", "url", "featured"]
	}
}
```

A writer who opens a project sees the pinned toolbar, the title as a heading, the summary under it, the cover, the body and the gallery. Client, Year, URL and Featured show under **Details** in the settings panel, after Publish.

An admin makes the same change in Content Types by choosing **Summary** from the `summary` row's **Show in** menu, and **Settings panel** from the menu of the four other rows.

The template ships the layout in its seed file:

```json title="seed.json"
{
	"slug": "projects",
	"editorLayout": {
		"summary": "summary",
		"panel": ["client", "year", "url", "featured"]
	}
}
```

## Goals

- The middle column shows what the published entry shows, with the panel open or closed.
- A schema owner decides, per collection, which fields are content and which are metadata.
- A collection that follows the naming conventions needs no setting.
- Agents set the layout with one call, get an error that names the field and the fix, and read back where every field shows.
- The layout never hides a field, and no stored content, content API response or published page changes.
- A user's personal sidebar layout can't hide a required field.
- The setting can later describe field groups, read-only fields and conditions without reshaping stored layouts.

## Non-goals

- Editing tags and bylines from the page. A separate feature plan covers the in-page pickers. This RFC shows them as links to their panel sections.
- Tabs in the settings panel. A separate feature plan covers them.
- Field groups, read-only or hidden fields, conditional fields and per-role visibility. [Room to grow](#room-to-grow) reserves their shape.
- A blocks field as the body. A blocks field renders as it does today.
- Per-entry layouts, and field placement that differs per user.
- Changing the SEO description fallback, which reads the field named `excerpt` on public routes.
- Changing where the WordPress importer puts imported custom fields.
- Changing any theme or the published page.

## Detailed design

### Places

A field shows in exactly one place.

| Place   | Shows                                     | Fields      | Allowed types                                      |
| ------- | ----------------------------------------- | ----------- | -------------------------------------------------- |
| Title   | The page heading                          | One or none | `string`, `slug`                                   |
| Summary | The lead under the title                  | One or none | `string`, `text`                                   |
| Cover   | The cover image                           | One or none | `image`                                            |
| Body    | The main content                          | One or none | `portableText` without a custom `widget`           |
| Page    | The remaining fields, in field order      | Any         | Any                                                |
| Panel   | The Details section of the settings panel | Any         | Any except `portableText`, `blocks` and `repeater` |

The settings panel is 320px to 480px wide, which is too narrow for a rich text, blocks or repeater field.

### The `editorLayout` setting

A collection gains an optional `editorLayout` property, next to `titleField` and `dateField`.

```ts
interface CollectionEditorLayout {
	/** The body field, or `false` for no body. */
	body?: string | false;
	/** The summary field, or `false` for no summary. */
	summary?: string | false;
	/** The cover field, or `false` for no cover. */
	cover?: string | false;
	/** Fields shown in the settings panel, in this order. */
	panel?: string[];
}
```

A missing key uses the convention. `false` leaves the role empty, and the field that the convention would have chosen shows as an ordinary page field. A missing `panel` puts no field in the panel, and `panel` can't list a field twice.

The title is not part of the setting. `titleField` already names it.

The setting is stored as JSON in a new nullable `editor_layout` column of `_emdash_collections`. The stored object holds only the keys that were set.

### Conventions

| Role    | Convention                                                                                                                                           |
| ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| Title   | `titleField`, otherwise a `string` field named `title`. The field is the title when its type is `string` or `slug`. This is the editor's rule today. |
| Body    | A field named `content`, otherwise a field named `body`                                                                                              |
| Summary | A field named `excerpt`                                                                                                                              |
| Cover   | A field named `featured_image`                                                                                                                       |

A conventional field takes its role only when its type is allowed for that role and `panel` doesn't list it. Listing `excerpt` in `panel` therefore moves it to the panel and leaves the summary empty.

### Resolving a layout

One function in `packages/core` resolves a collection's layout from its `titleField`, its `editorLayout` and its fields in field order. It never fails, and the manifest, the schema API and MCP all return its result.

1. **Title.** Take the field `titleField` names, or a `string` field named `title` when `titleField` isn't set. That field is the title when its type is `string` or `slug`. Otherwise the collection has no title, and a `text` field named by `titleField` is an ordinary field.
2. **Panel candidates.** Take each name in `panel`, in order, that names an existing field of a type the panel allows, other than the title. Keep the first occurrence of a repeated name.
3. **Body, summary and cover**, in that order. When the setting is `false`, the role is empty. When the setting names a field that exists, has an allowed type, and is neither the title nor a role resolved earlier, that field takes the role. Otherwise the convention applies: the conventional field takes the role when it passes the same checks and is not a panel candidate. When no field qualifies, the role is empty.
4. **Panel.** The panel candidates, without any field that took a role in step 3.
5. **Page.** Every field that is not the title, the summary or the cover and is not in the panel, in field order. The body is in this list, at its own position.

Each role resolves to `{ field, source }`. `source` is `"explicit"` when the value comes from `titleField` or `editorLayout`, including `false`, and `"default"` otherwise. `field` is `null` for an empty role.

The resolver ignores what it can't use: a name that fails a check, a key it doesn't know, and a `panel` item that isn't a string. This keeps the editor working when an older Worker deletes a field during a deploy, when a write fails partway on D1, where the registry has no real transaction, and when a later version stored a shape this version doesn't know.

### Reading and writing

**Schema API.** `PUT /_emdash/api/schema/collections/{slug}` accepts `editorLayout`. It needs the `schema:manage` permission, like every other collection setting.

| Value sent                                   | Effect                                                                                              |
| -------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| `editorLayout` omitted                       | No change                                                                                           |
| A key omitted                                | That key is unchanged                                                                               |
| A key set to a field name, `false` or a list | That key is replaced                                                                                |
| A key set to `null`                          | That key is removed, and its convention applies again. `titleField: null` works the same way today. |
| `editorLayout: null`                         | The whole setting is removed                                                                        |

The server validates the keys that were sent, against the collection's fields and against the stored values of the other keys. It keeps stored keys that weren't sent exactly as they are, including a key or an item shape from a later version that it doesn't know, and its checks skip stored items it doesn't know.

Creating a collection rejects `editorLayout`, because the fields don't exist yet. Create has no `titleField` input for the same reason. The create and update body schemas name `editorLayout` and `resolvedEditorLayout`, so these errors are raised instead of the keys being stripped as unknown.

Every response that returns a collection includes `editorLayout` when it is set. `GET` for one collection and the `PUT` response always include `resolvedEditorLayout`. The admin manifest includes `resolvedEditorLayout` for each collection, computed from the fields the manifest already loads.

Three other writes keep the stored setting valid:

- Deleting a field removes it from `editorLayout`, in the write that already clears `titleField` and `dateField`.
- Setting `titleField` to a `string` or `slug` field removes that field from `editorLayout`.
- Changing a field's type to one its place doesn't allow removes it from `editorLayout`.

**Errors.** Validation failures return 400 with code `INVALID_EDITOR_LAYOUT`. The message carries the whole explanation, because MCP clients may not show error details.

| Cause                         | Message                                                                                                   |
| ----------------------------- | --------------------------------------------------------------------------------------------------------- |
| Unknown field                 | `editorLayout.summary "excerp" is not a field on "posts" (fields: title, excerpt, content)`               |
| Wrong type for a role         | `editorLayout.cover "hero" must be an image field (got "string")`                                         |
| Title in the panel            | `editorLayout.panel cannot include "title": it is the title field and always shows on the page`           |
| Type not allowed in the panel | `editorLayout.panel cannot include "gallery": repeater fields need the page's width`                      |
| One field in two places       | `"excerpt" is both editorLayout.summary and in editorLayout.panel; a field can have only one place`       |
| Repeated name                 | `editorLayout.panel lists "client" twice`                                                                 |
| Unknown key                   | `editorLayout.groups is not supported by this version of EmDash (supported: body, summary, cover, panel)` |
| Writing the resolved layout   | `resolvedEditorLayout is read-only. Set editorLayout instead.`                                            |
| Set on create                 | `Set editorLayout after the collection's fields exist, with an update.`                                   |

**MCP.** `schema_update_collection` accepts `editorLayout` with the same rules. `schema_get_collection` and the update result always return `resolvedEditorLayout`, and `editorLayout` when it is set. The tool description states the rule in [Guidance for agents](#guidance-for-agents).

**CLI.** `emdash schema update <collection>` is a new command that calls the update endpoint. It accepts `--editor-layout <json>` and `--title-field <slug>`. `emdash schema get` prints both properties. An older server ignores `editorLayout` and still returns 200, so the command fails with `This site's EmDash version does not support editor layouts.` when the response has no `resolvedEditorLayout`.

**Seed files.** A seed collection accepts `editorLayout`. Seed validation checks it against the collection's declared fields with the rules above. Applying a seed sets it after the fields exist, in the step that sets `titleField` and `dateField`. A seed that declares `editorLayout` replaces the collection's whole setting with it, including when the seed updates an existing collection. A seed that doesn't declare it leaves the setting unchanged. `emdash export-seed` writes it when it is set.

**Transfer.** The transfer format's collection record gains an optional `editorLayout`, written when the setting is set.

### The page

The middle column renders the resolved layout from top to bottom.

1. **Toolbar.** When the collection has a body, the body's toolbar is pinned to the top of the column and stays there as the page scrolls. It always acts on the body. It comes first in the tab order as a single stop, and the arrow keys move between its buttons.
2. **Title.** The title renders as a large heading with no border and no visible label. Its accessible name is the field's label. A long title wraps and can't contain a line break. An empty title shows the placeholder "Untitled". Enter, or the down arrow at the end of the title, moves focus to the body. Length errors show under the title as they do today.
3. **Summary.** The summary renders as a lead under the title, with no box and no visible label. It keeps its `required` flag, length limits and error messages. An empty summary shows its label as the placeholder.
4. **Entry line.** One line shows the entry's terms from the collection's taxonomies, its bylines, its publication date or scheduled date, and the body's reading time. An item shows only when it has a value, and the line is omitted when it has none. Each item except the reading time is a link that reveals its control in the settings panel. A user whose role has no Bylines section sees the bylines as text.
5. **Cover.** The cover renders at the column's width, at the image's aspect ratio, up to 28rem tall. Replace, Edit and Remove appear over the image on hover and on keyboard focus, and stay visible on touch screens. An empty cover is a one-row control with the field's label. It keeps its `required` flag and error message.
6. **Page fields.** The fields in `page` render in order with visible labels, as they do today. The body is the exception: it has no visible label.

A field before the body in field order shows above it, and a field after the body shows below it. Admins reorder fields by dragging in Content Types.

A collection with no title has no heading. A collection with no body has no pinned toolbar, Outline section, word count or reading time. The Outline section's availability check, which looks for a field named `content` today, reads the resolved body. A collection with neither a title nor a body renders its fields as a form.

No field is hidden when it is empty.

### The Details section

Panel fields render in a settings panel section with the ID `details` and the heading "Details". Its default position is after Publish. It renders the fields in `panel` order with the same field frame as the page, and a `text` field starts at three rows unless it sets `rows`. The section shows only for collections whose resolved `panel` is not empty.

### Field frame and revealing a field

One field frame wraps every field in every place. It owns:

- the control's `id`, `field-<slug>`;
- the label, visible or visually hidden, with the required mark, the help text and the error;
- the comment control and the co-editing presence marker; and
- the `data-editorial-field` and `data-co-editing-field` attributes.

On a field with a hidden label, the comment control and the presence marker sit at the frame's top end corner. The comment control shows on hover, on keyboard focus, and whenever the field has an open thread. The body keeps today's behavior and has no field comment control.

One operation reveals a field. Given a field slug or a settings alias, it finds the field's place in the resolved layout. For a panel field it opens the settings panel, or the sheet on small screens, shows the Details section, scrolls to the field and focuses it. When the user has hidden Details, the reveal shows it until the entry is closed and leaves the saved personal layout unchanged.

`?field=` links, visual editing's links, validation and the entry line use this operation. The settings aliases `publishedAt`, `bylines`, `slug` and `seo` keep working, and `taxonomies` joins them. A field whose slug equals an alias wins over the alias, as it does today.

### Validation

Validation rules don't change, and every field is validated wherever it shows. The editor decides which fields are invalid from their values and definitions, not from the rendered controls. A required field, a length limit or an invalid URL is therefore found in a closed panel, an unmounted sheet or a hidden section. When a save or publish is blocked, the editor reveals the first invalid field in this order: title, summary, cover, page fields, panel fields.

### Personal sidebar layout

[Customizable admin sidebars](customizable-admin-sidebars.md) lets each user order and hide settings panel sections. `details` joins the built-in section IDs, and its row appears on **Settings → Personal → Sidebars**. This RFC amends two rules of that proposal in the same design pull request:

- **Order.** When a saved order doesn't list `details`, Details goes directly after Publish. Under the current rule a section missing from a saved order sorts after every listed section, which would put Details below Revisions for any user who has moved a section. The rule for other sections doesn't change.
- **Hiding.** A hidden Details section still shows in a collection where one of its fields is required. Revealing a field in a hidden Details section shows it until the entry is closed. Publish is the only other section that can't be hidden.

A user can't move a field between the page and the panel. That is the collection's decision.

### Content Types

The collection's field list shows two groups, **Page** and **Settings panel**. Each row shows a badge for its role: Title, Summary, Cover or Body.

Each row except the title's has a **Show in** menu. Each choice is one collection update.

| Choice         | Offered to                                    | Write                                                                                                               |
| -------------- | --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Page           | Every field                                   | Removes the field from `panel`, and sets to `false` the key of any role the field holds or would take by convention |
| Summary        | `string` and `text` fields                    | Sets `summary` to the field and removes the field from `panel`                                                      |
| Cover          | `image` fields                                | Sets `cover` to the field and removes the field from `panel`                                                        |
| Body           | `portableText` fields without a custom widget | Sets `body` to the field                                                                                            |
| Settings panel | Types the panel allows                        | Appends the field to `panel`. For a field that holds a role through the setting, sets that role's key to `false`.   |

Giving a role to a field takes it from the field that held it, which then shows on the page. The menu never removes a role's key, so taking a role away from one field never hands it to another by convention. Only an API write of `null` returns a role to its convention.

Dragging within the Settings panel group reorders `panel`. Dragging within the Page group reorders those fields among the positions they already hold in field order, so panel fields keep their positions. A field moves between the groups through the menu, not by dragging.

The list renders the resolved layout from each response. When an update fails, the list shows the server's message and keeps the previous layout.

The menu is on the collection's field list, not in the field editor dialog. The [block type editor](block-type-editor.md), which reuses that dialog for a block's fields, is unaffected.

### Other editor features

- **Editorial comments.** [Editorial comments](editorial-comments.md) puts a comment control beside each field label. This RFC amends that sentence for fields with a hidden label, as described under [Field frame and revealing a field](#field-frame-and-revealing-a-field). A panel field has the same comment control. The comments margin already lists threads on fields outside the page at the top of its column, and a panel field's threads show there. Below 1680px the margin and the settings panel don't show together, as today: opening the margin from a panel field closes the panel, and opening the panel again closes the margin.
- **Co-editing.** Fields bind to the room by slug, so a field's place doesn't change how it syncs. Presence shows on the field in the panel.
- **Revision view.** The revision view lists every field in field order, as it does today. Its two name checks, for `content` and `featured_image`, read the resolved body and cover.
- **Read-only users.** The layout is the same, with every control disabled.
- **Small screens.** The settings panel is a sheet below the `lg` breakpoint. Panel fields render in the sheet.

### Localization and accessibility

Every string goes through Lingui, and the layout uses logical Tailwind classes. Fields keep their IDs and accessible names, so tests and links that find a field by label or ID keep working. The implementation is checked in Arabic, in dark mode and at phone width.

### Plugins

Plugin APIs don't change. A field widget renders in either place with the props it gets today. Plugin panels keep their position and contract. A plugin that creates fields sets their place through the schema API.

### Guidance for agents

The `building-emdash-site` skill, the seed file reference and the MCP tool description teach one rule:

> The page holds what a visitor reads: the title, the summary, the cover, the body and other content. The settings panel holds short facts and settings about the entry, such as flags, IDs, dates, links and references. Name the body `content`, the summary `excerpt` and the cover `featured_image`, and the layout needs no setting.

The guidance also tells agents to confirm a write by checking that the result includes `resolvedEditorLayout`. A site on an older version accepts the call and ignores the setting.

The `emdash-cli` skill documents `schema update`. The `creating-plugins` skill says that a field widget must fit a 320px column.

### Room to grow

The setting follows one grammar: a place is an ordered list of items, and an item is a field. Later versions can accept an object as an item without changing the meaning of stored layouts.

| Later                            | Shape                                                                                   |
| -------------------------------- | --------------------------------------------------------------------------------------- |
| Field groups                     | An item `{ "label": "Client", "fields": ["client", "url"] }`, shown as a labelled group |
| Explicit page order              | A `page` list with the same grammar                                                     |
| Read-only and conditional fields | An item `{ "field": "sku", "readOnly": true, "when": { ... } }`                         |
| Per-role visibility              | A `roles` key on an item. It tidies the screen and is not access control.               |

A server rejects keys and item shapes it doesn't know on write and ignores them on read. A seed that uses a later shape fails with a clear error on an older server, and a layout stored by a later version still renders on an older one.

## Compatibility and migration

**Stored data.** One migration adds the nullable `editor_layout` column to `_emdash_collections`, guarded by `columnExists` like the `nav_group` migration. Existing rows hold `NULL`, which means "conventions only". No content table changes. Older code ignores the column, so a rollback needs no data change.

**APIs.** The collection update body gains one optional property, and collection responses gain up to two. The content API, generated types and published pages don't change. The admin manifest gains one property per collection.

**Field order.** A panel field keeps its position in field order, which the content list, the revision view and the schema API still use.

**Plugins.** No change.

**What an existing site sees after upgrading, with no setting:**

- A `string` or `slug` title renders as a heading with no box or label, the body loses its visible label, and the toolbar is pinned to the top of the column.
- A `string` or `text` field named `excerpt` moves from its field-order position to under the title.
- An `image` field named `featured_image` renders as the cover, above the page fields.
- A Portable Text field named `body`, in a collection without a Portable Text `content` field, gains the body treatment: the outline, the word count and the document styling.
- The entry line shows under the title for entries that have terms, bylines or a publication date.

Every field stays visible and editable, and keeps its ID, its accessible name and its `?field=` link. An admin returns `excerpt` or `featured_image` to an ordinary field by choosing **Page** in its Show in menu, which stores `false` for that role. The title heading, the hidden body label and the pinned toolbar have no setting. [Open questions](#open-questions) covers a site-wide way back.

**Personal sidebar layouts.** Stored layouts stay valid, and no stored layout is rewritten. The two amended rules apply only to the new Details section.

**Older versions.** An older server ignores `editorLayout` in an update and returns 200, and rejects a transfer package whose collection record contains it. A seed that declares `editorLayout` needs a version that supports it.

**Changesets.** Minor versions of `emdash` and `@emdash-cms/admin`. The changeset lists the visible changes above and how to set a role to none.

**Other proposals.** The design pull request amends [Customizable admin sidebars](customizable-admin-sidebars.md) and [Editorial comments](editorial-comments.md) as described above.

## Security and privacy

Writing `editorLayout` needs `schema:manage`, which only Admins hold. The setting holds field slugs of the same collection, validated on write. `panel` can't repeat a name, so the setting's size is bounded by the number of fields.

The layout is presentation. It never decides whether a role can read or write a field. A field in the panel is as readable and writable through the content API as a field on the page.

The manifest already sends each collection's field definitions to every signed-in user of the admin. The resolved layout adds the same field slugs and no content.

No additional security or privacy surface.

## Performance

No public route reads the layout or gains a query. The registry's collection reads return one more column.

The manifest resolves each collection's layout in memory from the collections and fields it already loads. It adds no query.

In the editor, the entry line reads the entry's terms with the query keys the Taxonomies section uses, one request per taxonomy assigned to the collection. While that section is mounted, the two share the requests. While it isn't, because the user has hidden it or the sheet is closed, the entry line makes them itself. These are admin requests.

## Failure handling

- **Invalid stored layout.** The resolver ignores references that fail its checks. A column value that isn't a JSON object counts as no setting.
- **Rejected write.** The stored setting is unchanged. Content Types shows the server's message and restores the previous groups.
- **Field deleted without pruning.** The resolver ignores the stale name. It stays in the stored setting until a write replaces that key.
- **Migration retry.** The migration checks for the column before adding it, so it can run again after a lost response on D1.
- **Blocked save.** The editor reveals the first invalid field, including one in a closed panel, a closed sheet or a hidden Details section.

## Verification

- **Resolver unit tests.** A table with one row per shipped collection shape: the default seed's Posts and Pages, the marketing template's Pages, the portfolio template's Projects and Pages, the fixtures whose body is named `body`, and a collection with no title or body. More rows cover `false`, an explicit field, a conventional field listed in `panel`, a stale name, a wrong type, the title field in `panel`, a repeated name, an unknown key and a `panel` item that isn't a string.
- **Core tests on SQLite and PostgreSQL.** A layout round-trips through the update and get endpoints. Each key merges, `null` resets a key, and `editorLayout: null` clears the setting. A write that sends one key succeeds while another stored key holds a stale name. Each error in the table returns its message. Deleting a field, changing its type and setting `titleField` prune the setting. `listColumns` and `quickCreate` survive a layout write, and the layout survives an `admin` write.
- **Seed tests.** A seed with a layout validates, applies after its fields, and round-trips through `export-seed`. A seed that names an undeclared field fails validation.
- **MCP and CLI tests.** `schema_update_collection` and `emdash schema update` set a layout, the read-back matches, and a failed write returns the full message.
- **Admin component tests.** The title, summary and cover render without visible labels and keep their accessible names. Enter in the title focuses the body. A panel field renders in Details and not on the page. Details is absent when `panel` is empty. An empty summary and an empty cover stay on the page.
- **Personal layout tests.** A saved order without `details` shows Details after Publish, and the position of every other section is unchanged. A hidden Details section shows in a collection with a required panel field and stays hidden in one without.
- **Browser tests.** Publishing with an empty required panel field while the panel is closed opens the panel and focuses the field, and the same at phone width opens the sheet. Publishing with an over-long value in a hidden Details section shows the section. A `?field=` link to a panel field opens the panel. The pinned toolbar formats a selection in the body after focus has been in the title, and takes one Tab stop. A comment and a presence marker work on a panel field. The Show in menu changes a field's place in Content Types, and dragging reorders each group.
- **Visual regression.** New baselines for the editor with a saved entry, a new entry and a closed panel, in light mode, dark mode and Arabic.
- **Manual check.** An upgraded site with a saved personal sidebar layout and no `editorLayout` shows every field.

## Rollout and implementation

Three implementation pull requests, built as one stack. After the first alone, the API would accept a layout that the editor doesn't render, so the first merges only once the second is approved. All three merge before the next release is cut, because the Show in menu is how an admin turns off a role that a convention assigned.

1. **Model and API.** The migration, the resolver, validation, the update and get endpoints, the manifest, MCP, the CLI command, seeds, export, transfer, the skills and the reference docs.
2. **Editor.** The field frame, the reveal operation, the page, the Details section, validation order, the revision view's two checks, and the personal sidebar rules. The templates set a layout where the conventions don't cover them, as the portfolio's Projects does.
3. **Content Types.** The two groups and the Show in menu.

A behavior-preserving refactor that extracts the field frame from `ContentEditor.tsx` can merge before this RFC is accepted.

There is no feature flag. The page rendering applies to every collection once the three changes are released.

## Alternatives

- **A `placement` key in each field's `options`.** The prototype used this. Field updates replace `options` as a whole, so any script that updates a field's options removes its placement. Blocks fields reject unknown options, the manifest replaces a select field's `options` with its choices, and a plugin widget's own options share the object. A role held by one field also needs a tie-break across fields.
- **A key in the collection's `admin` settings.** An `admin` update replaces the whole object, and `parseCollectionAdmin` drops keys it doesn't know, so a layout stored there can be removed by an unrelated write.
- **Layout presets per collection,** such as Article and Page. A preset can't say that a product's SKU is metadata or that a portfolio's `summary` is the summary.
- **A separate layout resource per content type,** as Contentful has. A resource apart from the schema drifts from it when fields change, and needs its own endpoints and seed format.
- **A layout builder with rows, columns and tabs,** as Strapi and Craft have. It is a larger design, and the grammar in [Room to grow](#room-to-grow) can reach groups and order without it.
- **Opt-in per collection.** Existing sites would keep the form until someone changed a setting, and the admin would carry two editors with no end date.
- **Field placement per user.** Team members would see different forms for the same entry. None of the products reviewed offers it.

## Drawbacks

- Every site sees a different editor after upgrading, on a minor release.
- A convention can guess wrong. A site whose `excerpt` isn't a summary gets it under the title until an admin sets the role to none.
- A collection has two related properties, `editorLayout` and `resolvedEditorLayout`. Writing the second fails with a message that names the first.
- The panel has its own order, separate from field order.
- `titleField` is documented as the content list's Title column. It also decides the editor's heading, which the editor already does today.
- Below 1680px, a panel field and its comment thread can't be seen at the same time.
- `ContentEditor.tsx` is about 5,500 lines, and the editor change moves comments, presence and validation onto the shared frame.

## Open questions

- **Should a site have a way back to the form?** This RFC proposes none. If Maintainers want one, a single site-wide setting kept for a fixed number of releases costs less than a setting per collection.
- **Should `summary` and `cover` also be conventional field names?** This RFC keeps the conventions to names EmDash already uses, plus `body`.
- **Should the SEO description follow the summary role?** It follows the name `excerpt` today, and changing it affects published pages.
- **Is "Details" the right heading for the panel section?**
