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

Each collection gets an editor layout: a setting that arranges the content editor in three places.

- The **header** shows the title, other fields, and the entry's terms, bylines, publication date and reading time, in the order the template's page shows them above the body.
- The **page** shows the body and the other content below the header.
- The **settings panel** shows what the entry's own published page doesn't show, such as flags, IDs and internal notes.

Fields on the page and in the settings panel can be grouped into named sections. Every field keeps its own name and label.

A collection without a layout gets a default that follows EmDash's blog template. Fields named `excerpt` and `featured_image` show in the header with the terms, bylines, date and reading time, and every other field shows on the page in field order.

Admins arrange the layout in Content Types by dragging fields between and within the places, or with each field's **Show in** menu. Agents and scripts set it through the schema API, MCP, the CLI and seed files, and read back where every field shows. EmDash's templates ship a layout that matches their own pages. Each user's personal sidebar layout keeps working inside the layout the collection sets.

## Problem and user case

The content editor has two columns. The settings panel, which [Customizable admin sidebars](customizable-admin-sidebars.md) calls the editor sidebar, holds the entry's metadata: publishing, URL and language, ownership, bylines, translations, taxonomies, SEO, plugin panels, the outline and revisions. The middle column renders every schema field as a labelled control in schema order.

Writers get a form where they expect a page:

- The title is a boxed input with a "Title" label.
- In the default Posts collection, Excerpt is a text box below the body, although the blog template shows it under the title.
- Who wrote the entry, when it was published and how it is tagged show only in the settings panel. With the panel closed, the page shows none of them.

Each template decides what its page shows above the body, and in what order:

| Template  | Above the body                                                               | File                                              |
| --------- | ---------------------------------------------------------------------------- | ------------------------------------------------- |
| Blog      | Tags, title, excerpt, bylines with the date and reading time, featured image | `templates/blog/src/pages/posts/[slug].astro`     |
| Starter   | Featured image, title, date, categories                                      | `templates/starter/src/pages/posts/[slug].astro`  |
| Portfolio | Title, summary, client, year, disciplines, website, cover image              | `templates/portfolio/src/pages/work/[slug].astro` |

The editor has no way to follow any of them.

Schema owners can't say that a field is metadata, or group related fields. A "Show on home page" switch or an external ID renders in the middle column next to the content.

The editor finds its special fields by name, in separate places. The body is a Portable Text field named `content` (`ContentEditor.tsx`, `editor-sections.ts`, `RevisionViewCanvas.tsx`). The featured image treatment applies to a field named `featured_image` (`ContentEditor.tsx`, `RevisionFieldValue.tsx`). A collection whose body is named `body`, as the `emdash-cli` skill and the end-to-end fixtures name it, gets no outline and no document styling.

Agents have little control over how a collection presents in the admin. No MCP tool writes a collection's `admin` settings, such as `listColumns`. The CLI has no command that updates a collection, so an agent working through the CLI can't set `titleField` either.

Other products solve the same problem with one layout per content type. Notion applies [one layout per database](https://www.notion.com/help/layouts), keeps the title in a heading that can't be removed, and shows chosen properties as rows under it. Craft stores [one field layout per entry type](https://craftcms.com/docs/5.x/system/fields.html) with tabs of fields. Contentful keeps an [editor interface](https://www.contentful.com/developers/docs/extensibility/app-framework/editor-interfaces/) per content type, which its Management API reads and writes. WordPress has no admin screen for layout, and custom fields land in a meta box area [below the content](https://github.com/WordPress/gutenberg/issues/84587) where writers miss them.

The [prototype](https://emdash-editor-page-layout-prototype.gifted-market-6ca.workers.dev) shows the editor with made-up content. It predates groups, header property rows and the Content Types layout screen, and it shows a hover row that this proposal drops. It also shows in-page pickers and panel tabs, which would be separate feature plans.

## Example

The portfolio template's Projects collection has these fields, in order: `title` (string), `featured_image` (image), `summary` (text), `client` (string), `year` (string), `url` (url), `featured` (boolean), `content` (Portable Text), `gallery` (repeater). Its only taxonomy is `tag`, labelled "Disciplines". The project page shows the title, the summary, the client, year, disciplines and website, then the cover image. It never shows `featured`, which the home page uses to pick projects.

The template's seed file sets a layout that matches the page:

```json title="seed.json"
{
	"slug": "projects",
	"editorLayout": {
		"header": ["title", "summary", "client", "year", "terms:tag", "url", "featured_image"],
		"panel": ["featured"]
	}
}
```

An agent sets the same layout on a running site with `schema_update_collection`, sending `{ "slug": "projects", "editorLayout": { ... } }`. The response, and any later `schema_get_collection`, carries the setting and the resolved layout:

```json
{
	"editorLayout": {
		"header": ["title", "summary", "client", "year", "terms:tag", "url", "featured_image"],
		"panel": ["featured"]
	},
	"resolvedEditorLayout": {
		"title": "title",
		"body": "content",
		"header": ["title", "summary", "client", "year", "terms:tag", "url", "featured_image"],
		"page": ["content", "gallery"],
		"panel": ["featured"],
		"source": { "header": "explicit", "page": "default", "panel": "explicit", "body": "default" }
	}
}
```

A writer who opens a project sees the pinned toolbar, the title as a heading, and the summary as lead text. Below them, four property rows show Client, Year, Disciplines and Website, each with its control. The cover image, the body and the gallery follow. Featured shows under **Details** in the settings panel, after Publish.

An admin makes the same arrangement in Content Types. They drag Summary, Client, Year and Website into the Header area, add Disciplines with **Add to header**, and drag Featured into the Settings panel area.

Groups collect related fields. A shop's Products collection could keep the internal SKU and stock count together in the settings panel:

```json
{ "panel": [{ "id": "inventory", "label": "Inventory", "fields": ["sku", "stock"] }] }
```

## Goals

- The editor shows what the published page shows, in the same reading order, with the settings panel open or closed.
- A template sets its header in one place, and changing that setting changes the editor.
- EmDash's own templates declare headers that match their pages.
- A schema owner arranges a collection's editor: which fields the page shows and which it doesn't, their order, and named groups.
- A collection without a layout gets a default that needs no setting for the blog template's field names.
- Agents set the layout with one call, get an error that names the field and the fix, and read back where every field shows.
- Every field keeps its own name and label, and the layout adds no other names for fields.
- The layout never hides a field, and no stored content, content API response or published page changes.
- A user's personal sidebar layout can't hide a required field.
- The setting can later describe field widths, read-only fields, conditions and per-role visibility without reshaping stored layouts.

## Non-goals

- Editing terms and bylines from the header. In-page pickers would be a separate feature plan. This RFC shows them and links them to their settings panel sections.
- Tabs in the settings panel, which would be a separate feature plan.
- Field widths, read-only or hidden fields, conditional fields and per-role visibility. [Room to grow](#room-to-grow) reserves their shape.
- Header parts after the body, such as the starter template's tags.
- Copying a theme's columns or exact positions. The editor shows one column in reading order, and Preview shows the exact page.
- Reading the header from the theme's code or from a rendered page.
- A blocks field as the body. A blocks field renders on the page as it does today.
- Per-entry layouts, and placement that differs per user.
- Changing the SEO description fallback, which reads the field named `excerpt` on public routes.
- Changing where the WordPress importer puts imported custom fields.
- Changing any theme or the published page.

## Detailed design

### Places

A field shows in exactly one place.

| Place          | Shows                                                                     | Accepts                                                                                                |
| -------------- | ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| Header         | The title and what the template's page shows above the body, in its order | The title field, fields of every type except `portableText`, `blocks` and `repeater`, and header parts |
| Page           | The body and the other fields, in order                                   | Any field except the title, and groups                                                                 |
| Settings panel | Sections after Publish, for what the entry's own page doesn't show        | Fields of every type except `portableText`, `blocks` and `repeater`, and groups                        |

The title always shows in the header, even when a template shows it only in the page's `<title>`. The body always shows on the page. The settings panel is 320px to 480px wide (`EDITOR_SETTINGS_MIN_WIDTH_PX` and `EDITOR_SETTINGS_MAX_WIDTH_PX` in `ContentEditor.tsx`), and the header is a column of reading width, so neither holds rich text, blocks or repeater fields.

### Header items

| Item               | Renders as                                             |
| ------------------ | ------------------------------------------------------ |
| The title field    | The page heading                                       |
| A `text` field     | Lead text                                              |
| An `image` field   | An image at the column's width                         |
| Any other field    | A property row: the field's label, then its control    |
| `terms`            | The entry's terms in every taxonomy the collection has |
| `terms:<taxonomy>` | The entry's terms in one taxonomy, such as `terms:tag` |
| `bylines`          | The entry's bylines                                    |
| `publishedAt`      | The entry's publication date, or its scheduled date    |
| `readingTime`      | The body's reading time                                |

`terms`, `terms:<taxonomy>`, `bylines`, `publishedAt` and `readingTime` are header parts. A taxonomy name in `terms:<taxonomy>` uses the field slug format. Field slugs use only lowercase letters, digits and underscores, and `terms` and `bylines` are reserved field slugs (`RESERVED_FIELD_SLUGS` in `schema/types.ts`), so no header part can share a field's name. Templates use the same names for the data, as in `post.data.terms` and `post.data.bylines`, and `publishedAt` is already the editor's settings link for the publication date.

Neighbouring items combine:

- Consecutive property rows form one block, like a list of properties.
- A terms part next to a property row joins the block as a row labelled with the taxonomy's label. For `terms`, each taxonomy gets its own row. Anywhere else, a terms part renders as a line of chips.
- Consecutive `bylines`, `publishedAt` and `readingTime` parts render as one line, separated by dots.

### Groups

A group is a named section of fields on the page or in the settings panel.

```ts
interface EditorLayoutGroup {
	/** Unique within the layout. Uses the field slug format. */
	id: string;
	/** The section heading, 1 to 100 characters. */
	label: string;
	/** The fields in the group, in order. At least one. */
	fields: string[];
}
```

A group can't hold the title, the body, another group, or a field its place doesn't accept. A group's label is stored text, like a field's label, and is not translated. The header has no groups.

### The `editorLayout` setting

A collection gains an optional `editorLayout` property, next to `titleField` and `dateField`.

```ts
type EditorLayoutItem = string | EditorLayoutGroup;

interface CollectionEditorLayout {
	/** The header, in reading order: field slugs and header parts. */
	header?: string[];
	/** The page, in order: field slugs and groups. */
	page?: EditorLayoutItem[];
	/** The settings panel, in order: field slugs and groups. */
	panel?: EditorLayoutItem[];
	/** The body field, or `false` for no body. */
	body?: string | false;
}
```

A missing key uses its default. No list can name a field or a header part twice, and no two groups can share an ID.

The title is not part of the setting. `titleField` already names it.

The setting is stored as JSON in a new nullable `editor_layout` column of `_emdash_collections`. The stored object holds only the keys that were set.

### Defaults

| Key      | Default                                                                                                                                                 |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `header` | `terms`, the title, a `text` field named `excerpt`, `bylines`, `publishedAt`, `readingTime`, and an `image` field named `featured_image`, in that order |
| `body`   | A Portable Text field named `content`, otherwise one named `body`                                                                                       |
| `page`   | Every field that the header and the settings panel don't hold, in field order                                                                           |
| `panel`  | Nothing                                                                                                                                                 |

The default header is the blog template's order, with `terms` where the template shows its tags. A field that `page` or `panel` lists is left out of it.

### The title

The title is the field `titleField` names, or a field named `title` when `titleField` isn't set. That field is the title when its type is `string` or `slug`, which is the editor's rule today. Otherwise the collection has no title, and a `text` field named by `titleField` is an ordinary field.

### Resolving a layout

One function in `packages/core` resolves a collection's layout from its `titleField`, its `editorLayout`, its taxonomies and its fields in field order. It never fails, and the manifest, the schema API and MCP all return its result.

1. **Title.** As described above.
2. **Body.** When `body` is `false`, there is no body. When it names a Portable Text field without a custom widget that isn't the title, that field is the body. Otherwise the default applies to fields that pass the same checks.
3. **Header.** When `header` is set, take each item in order that is the title, a field the header accepts, or a header part that applies. `terms` applies when the collection has a taxonomy, `terms:<taxonomy>` when the collection has that taxonomy, and `readingTime` when there is a body. When `header` isn't set, take the default header, without the fields that `page` or `panel` lists and without the parts that don't apply. In either case, keep the first occurrence of a repeated item, and put the title first when the list doesn't include it. When `terms` and a `terms:<taxonomy>` part both appear, keep `terms` at its position and drop the other.
4. **Settings panel.** When `panel` is set, take each item in order. A field is kept when the settings panel accepts it and the header doesn't hold it. A group keeps the fields that pass the same checks, and a group left with no fields is dropped.
5. **Page.** When `page` is set, take each item in order, with the same checks against the page's rules and against the fields steps 3 and 4 placed. A body listed in a group is skipped. Then an unplaced body goes first on the page, and the other unplaced fields follow the listed items, in field order. When `page` isn't set, the page is every field no earlier step placed, in field order.

`source` reports, for each key, `"explicit"` when the setting sets it and `"default"` otherwise.

The resolver ignores what it can't use: a name that fails a check, a key it doesn't know, a repeated group ID, and an item shape it doesn't know. A field in an item this version doesn't know shows on the page. This keeps the editor working when an older Worker deletes a field during a deploy, when a write fails partway on D1, where the registry has no real transaction, and when a later version stored a shape this version doesn't know.

### Reading and writing

**Schema API.** `PUT /_emdash/api/schema/collections/{slug}` accepts `editorLayout`. It needs the `schema:manage` permission, like every other collection setting.

| Value sent                   | Effect                                                                                           |
| ---------------------------- | ------------------------------------------------------------------------------------------------ |
| `editorLayout` omitted       | No change                                                                                        |
| A key omitted                | That key is unchanged                                                                            |
| A key set to a list or value | That key is replaced                                                                             |
| A key set to `null`          | That key is removed, and its default applies again. `titleField: null` works the same way today. |
| `editorLayout: null`         | The whole setting is removed                                                                     |

The server validates the keys that were sent, against the collection's fields and against the stored values of the other keys. It keeps stored keys that weren't sent exactly as they are, including a key or an item shape from a later version that it doesn't know, and its checks skip stored items it doesn't know. A change that moves a field from one place to another sends both keys in one write.

`terms` is accepted whether or not the collection has a taxonomy, and `terms:<taxonomy>` whether or not that taxonomy exists or belongs to the collection, because a seed sets the layout before it creates taxonomies. `readingTime` is accepted without a body. The resolver drops each of them while it doesn't apply.

Creating a collection rejects `editorLayout`, because the fields don't exist yet. Create has no `titleField` input for the same reason. The create and update body schemas name `editorLayout` and `resolvedEditorLayout`, so these errors are raised instead of the keys being stripped as unknown.

Every response that returns a collection includes `editorLayout` when it is set. `GET` for one collection and the `PUT` response always include `resolvedEditorLayout`. The admin manifest includes `resolvedEditorLayout` for each collection, computed from the fields and taxonomies the manifest already loads.

Three other writes keep the stored setting valid:

- Deleting a field removes it from every list and group, in the write that already clears `titleField` and `dateField`. A group left empty is removed.
- Setting `titleField` to a `string` or `slug` field removes that field from `page` and `panel`.
- Changing a field's type to one its place doesn't accept removes it from that place, and it shows on the page.

**Errors.** Validation failures return 400 with code `INVALID_EDITOR_LAYOUT`. The message carries the whole explanation, because MCP clients may not show error details.

| Cause                       | Message                                                                                                                                                                      |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Unknown name in the header  | `editorLayout.header "tags" is not a field on "posts" or a header part (fields: title, excerpt, content; parts: terms, terms:<taxonomy>, bylines, publishedAt, readingTime)` |
| Unknown field               | `editorLayout.panel "featurd" is not a field on "posts" (fields: title, excerpt, content)`                                                                                   |
| Type a place doesn't accept | `editorLayout.panel cannot include "gallery": rich text, blocks and repeater fields need the page's width (got "repeater")`                                                  |
| Title outside the header    | `editorLayout.panel cannot include "title": it is the title field and always shows in the header`                                                                            |
| Body in a group             | `editorLayout.page group "intro" cannot include "content": the body can't be in a group`                                                                                     |
| Wrong body type             | `editorLayout.body "layout" must be a Portable Text field (got "blocks")`                                                                                                    |
| Unknown item                | `editorLayout.panel item 1 is not a field slug or a group`                                                                                                                   |
| Overlapping terms           | `editorLayout.header lists "terms" and "terms:tag"; "terms" already includes every taxonomy`                                                                                 |
| One field in two places     | `"excerpt" is in both editorLayout.header and editorLayout.panel; a field can have only one place`                                                                           |
| Repeated item               | `editorLayout.panel lists "client" twice`                                                                                                                                    |
| Invalid group ID            | `editorLayout.panel group id "Project Info" must use lowercase letters, digits and underscores, starting with a letter`                                                      |
| Repeated group ID           | `editorLayout has two groups with the id "inventory"`                                                                                                                        |
| Empty group                 | `editorLayout.panel group "inventory" has no fields`                                                                                                                         |
| Unknown key                 | `editorLayout.columns is not supported by this version of EmDash (supported: header, page, panel, body)`                                                                     |
| Writing the resolved layout | `resolvedEditorLayout is read-only. Set editorLayout instead.`                                                                                                               |
| Set on create               | `Set editorLayout after the collection's fields exist, with an update.`                                                                                                      |

**MCP.** `schema_update_collection` accepts `editorLayout` with the same rules. `schema_get_collection` and the update result always return `resolvedEditorLayout`, and `editorLayout` when it is set. The tool description states the rule in [Guidance for agents](#guidance-for-agents).

**CLI.** `emdash schema update <collection>` is a new command that calls the update endpoint. It accepts `--editor-layout <json>` and `--title-field <slug>`. `emdash schema get` prints both properties. An older server ignores `editorLayout` and still returns 200, so the command fails with `This site's EmDash version does not support editor layouts.` when the response has no `resolvedEditorLayout`.

**Seed files.** A seed collection accepts `editorLayout`. Seed validation checks it against the collection's declared fields with the rules above. Applying a seed sets it after the fields exist, in the step that sets `titleField` and `dateField`. A seed that declares `editorLayout` replaces the collection's whole setting with it, including when the seed updates an existing collection. A seed that doesn't declare it leaves the setting unchanged. `emdash export-seed` writes the setting when it is set, without the items that fail the resolver's checks, so the exported seed validates.

**Transfer.** The transfer format's collection record gains an optional `editorLayout`, written when the setting is set.

### The header

When the collection has a body, the body's toolbar is pinned to the top of the middle column and stays there as the page scrolls. It always acts on the body. It comes first in the tab order as a single stop, and the arrow keys move between its buttons.

The header renders its items in order:

- **Title.** A large heading with no border and no visible label. Its accessible name is the field's label. A long title wraps and can't contain a line break. An empty title shows the placeholder "Untitled". Enter, or the down arrow at the end of the title, moves focus to the next header field or the body. Length errors show under the title as they do today.
- **Text field.** Lead text with no box and no visible label. Its accessible name is the field's label. It keeps its `required` flag, length limits and error messages. An empty one shows its label as a faint placeholder.
- **Image field.** The image at the column's width and its own aspect ratio, up to 28rem tall. Replace, Edit and Remove appear over the image on hover and on keyboard focus, and stay visible on touch screens. An empty one is a faint one-line control with an add icon and the field's label. It keeps its `required` flag and error message.
- **Property row.** The field's label on the start side and its control on the end side, as compact as the control allows. The required mark and errors show in the row. A trusted plugin field widget gets `minimal`, which today's widgets use to leave out their own label. For a sandboxed widget, the row's label replaces the label the host draws today. An empty control shows a faint "Empty" placeholder where it has one.
- **Terms.** A line of chips, each linking to the Taxonomies section of the settings panel. Inside a property block, a row labelled with the taxonomy's label holds the chips, and an empty row shows a faint "Empty" link to the Taxonomies section.
- **Bylines, date and reading time.** One line. Each byline and the date link to their settings panel controls. A user whose role has no Bylines section sees the bylines as text.

Two rules decide what shows when it's empty. A header field always shows, because the header is its only place. A header part shows only when it has a value, because the settings panel also holds it, except a terms row inside a property block, which always shows.

A collection with no title has no heading. A collection with no body has no pinned toolbar, Outline section, word count or reading time. The Outline section's availability check, which looks for a field named `content` today, reads the resolved body.

### The page

The page renders its items in order below the header. Fields have visible labels, as they do today, except the body. A group renders its label as a heading above its fields.

A collection with neither a title nor a body renders its fields as a form. No field is hidden when it is empty.

### The settings panel

Panel fields that aren't in a group show in a section with the ID `details` and the heading "Details", in the order `panel` lists them, wherever they appear in the list. Each group in the panel is a section of its own, with the ID `group:<id>` and the group's label as its heading. Details comes first, then the groups in the order `panel` lists them. By default they sit directly after Publish.

These sections render their fields with the same field frame as the page, and a `text` field starts at three rows unless it sets `rows`. A section shows only when it has fields.

### Field frame and revealing a field

One field frame wraps every field in every place, including property rows. It owns:

- the control's `id`, `field-<slug>`;
- the label, visible or visually hidden, with the required mark, the help text and the error;
- the comment control and the co-editing presence marker; and
- the `data-editorial-field` and `data-co-editing-field` attributes.

On a field with a hidden label, the comment control and the presence marker sit at the frame's top end corner. The comment control shows on hover, on keyboard focus, and whenever the field has an open thread. The body keeps today's behavior and has no field comment control.

One operation reveals a field or a settings panel section. Given a field slug or a settings alias, it finds the field's place in the resolved layout. For a panel field it opens the settings panel, or the sheet on small screens, shows the field's section, scrolls to the field and focuses it. When the user has hidden that section, the reveal shows it until the entry is closed and leaves the saved personal layout unchanged. The header's terms, bylines and date links reveal their sections the same way.

`?field=` links, visual editing's links, validation and the header use this operation. The settings aliases `publishedAt`, `bylines`, `slug` and `seo` keep working, and `taxonomies` joins them. A field whose slug equals an alias wins over the alias, as it does today.

### Validation

Validation rules don't change, and every field is validated wherever it shows. The editor decides which fields are invalid from their values and definitions, not from the rendered controls. A required field, a length limit or an invalid URL is therefore found in a closed panel, an unmounted sheet or a hidden section. When a save or publish is blocked, the editor reveals the first invalid field in the order the editor shows them: the header, the page, then the settings panel's sections in the user's order.

### Personal sidebar layout

[Customizable admin sidebars](customizable-admin-sidebars.md) lets each user order and hide settings panel sections. Details and the groups' sections join them as layout sections, with the IDs `details` and `group:<id>`, and their rows appear on **Settings → Personal → Sidebars**. Groups in several collections that share an ID share one row there, labelled with the label from the first of those collections in the default navigation order. This RFC amends three rules of that proposal in the same design pull request:

- **Order.** When a saved order doesn't list a layout section, it goes directly after Publish: Details first, then the groups in the order the collection's `panel` lists them. Under the current rule a section missing from a saved order sorts after every listed section, which would put Details below Revisions for any user who has moved a section. The rule for other sections doesn't change.
- **Hiding.** A hidden layout section still shows in a collection where it holds a required field.
- **Revealing.** Any section the user has hidden shows while the editor reveals a field or section in it, until the entry is closed.

Publish stays the only section that can never be hidden. A user can't move a field between places. That is the collection's decision.

### Content Types

A collection's field list becomes its editor layout. It has three areas, **Header**, **Page** and **Settings panel**, with each field in the area where it shows. Each row keeps the field's own label and type.

- **Header parts.** The Header area also has rows for its header parts, labelled **Taxonomies** for `terms`, with the taxonomy's own label for `terms:<taxonomy>`, and **Bylines**, **Publication date** and **Reading time**. Each part's menu removes it from the header. **Add to header** lists the parts the header doesn't have: each of the collection's taxonomies while the header has no `terms`, Taxonomies while it has no `terms:<taxonomy>`, the bylines, the date, and the reading time when there is a body.
- **Fixed rows.** The title's row stays in the Header area. The body's row stays in the Page area and outside groups.
- **Dragging.** A row moves within an area, into another area, or into or out of a group. A group moves within its area, or into the other of Page and Settings panel when that place accepts all its fields. Keyboard users move rows and groups with the same controls they use today.
- **Show in menu.** Each field row has **Show in** with **Header**, **Page** and **Settings panel**, each offered when that place accepts the field. Its **Group** submenu lists the groups in the field's area, and **New group**.
- **Groups.** The Page and Settings panel areas each have an **Add group** button. A new group asks for a label. Its ID is the label in lowercase ASCII letters, digits and underscores, or `group_1`, `group_2` and so on when that leaves nothing, with `_2`, `_3` and so on added when the ID is taken. Renaming a group keeps its ID, because personal sidebar layouts store it. A group's menu renames it or removes it, and removing a group keeps its fields in the area.

Each change is one collection update. It sends each key it changes as the full list the area shows, and the list renders the resolved layout from the response. When an update fails, the list shows the server's message and keeps the previous layout.

The list arranges the editor layout and no longer changes field order. Field order still sets the default page order, and the schema API still returns fields in that order. The field reorder endpoint keeps working.

The field editor dialog is unchanged. The [block type editor](block-type-editor.md), which reuses that dialog for a block's fields, is unaffected.

### Other editor features

- **Editorial comments.** [Editorial comments](editorial-comments.md) puts a comment control beside each field label. This RFC amends that sentence for fields with a hidden label, as described under [Field frame and revealing a field](#field-frame-and-revealing-a-field). Property rows and panel fields have the same comment control. The comments margin already lists threads on fields outside the page at the top of its column, and a panel field's threads show there. Below 1680px the margin and the settings panel don't show together, as today: opening the margin from a panel field closes the panel, and opening the panel again closes the margin.
- **Co-editing.** Fields bind to the room by slug, so a field's place doesn't change how it syncs. Presence shows on the field wherever it is.
- **Revision view.** The revision view lists fields in the order the editor shows them: the header's fields, the page's fields, then the settings panel's fields. Its two name checks, for `content` and `featured_image`, read the resolved body and the header's image fields.
- **Read-only users.** The layout is the same, with every control disabled.
- **Small screens.** The settings panel is a sheet below the `lg` breakpoint. Panel fields render in the sheet, and property rows stack the label above the control when the column is narrow.

### Localization and accessibility

Every string goes through Lingui, and the layout uses logical Tailwind classes. In right-to-left locales, a property row's label sits on the right. Fields keep their IDs and accessible names, so tests and links that find a field by label or ID keep working. Group headings are real headings, and panel group sections are labelled by their headings. The implementation is checked in Arabic, in dark mode and at phone width.

### Plugins

Plugin APIs don't change. A field widget renders in any place with the props it gets today, and with `minimal` in a property row. Plugin panels keep their position and contract. A plugin that creates fields sets their place through the schema API.

### Guidance for agents

The `building-emdash-site` skill, the seed file reference and the MCP tool description teach one rule:

> List in `header` what the entry's own page shows above the body, in the same order, using field slugs and the header parts `terms`, `terms:<taxonomy>`, `bylines`, `publishedAt` and `readingTime`. Keep the body and the other content that page shows on the page. Put what that page doesn't show, such as flags, IDs, internal notes and fields used only in listings, in the settings panel, and group related fields. When you change the template, change the layout in the same change.

The guidance also tells agents to confirm a write by checking that the result includes `resolvedEditorLayout`. A site on an older version accepts the call and ignores the setting.

The `emdash-cli` skill documents `schema update`. The `creating-plugins` skill says that a field widget must fit a 320px column and honour `minimal`.

### Room to grow

The setting follows one grammar: a place is an ordered list of items, and an item is a field slug, a header part or a group. Later versions can accept an object for a field item and add keys to items without changing the meaning of stored layouts.

| Later                            | Shape                                                                                     |
| -------------------------------- | ----------------------------------------------------------------------------------------- |
| Field widths                     | `{ "field": "year", "width": "half" }`                                                    |
| Read-only and conditional fields | `{ "field": "sku", "readOnly": true, "when": { ... } }`                                   |
| Per-role visibility              | A `roles` key on a field item or a group. It tidies the screen and is not access control. |
| Header parts after the body      | A `footer` list with the same items as the header                                         |

A server rejects keys and item shapes it doesn't know on write and ignores them on read. A seed that uses a later shape fails with a clear error on an older server. A layout stored by a later version still renders on an older one, with the fields of unknown items on the page.

## Compatibility and migration

**Stored data.** One migration adds the nullable `editor_layout` column to `_emdash_collections`, guarded by `columnExists` like the `nav_group` migration. Existing rows hold `NULL`, which means "defaults only". No content table changes. Older code ignores the column, so a rollback needs no data change.

**APIs.** The collection update body gains one optional property, and collection responses gain up to two. The content API, generated types and published pages don't change. The admin manifest gains one property per collection.

**Plugins.** No change.

**What an existing site sees after upgrading, with no setting:**

- A `string` or `slug` title renders as a heading with no box or label, the body loses its visible label, and the toolbar is pinned to the top of the column.
- A `text` field named `excerpt` and an `image` field named `featured_image` move into the header, in the blog template's order.
- The entry's terms, bylines, publication date and reading time show in the header when it has them.
- A Portable Text field named `body`, in a collection without a Portable Text `content` field, gains the body treatment: the outline, the word count and the document styling.
- The revision view lists the header's fields first.
- In Content Types, the field list shows the Header, Page and Settings panel areas, and dragging arranges the editor instead of changing field order.

Every field stays visible and editable under its own label, and keeps its ID, its accessible name and its `?field=` link. An admin returns `excerpt` or `featured_image` to the page by dragging it into the Page area. The title heading, the hidden body label and the pinned toolbar have no setting. [Open questions](#open-questions) covers a site-wide way back.

`excerpt` and `featured_image` already carry these meanings elsewhere in EmDash: SEO uses `excerpt` as the description fallback, and the editor gives `featured_image` its featured image card.

**Field order.** Field order still sets the default page order, the order the schema API returns, and the order seeds export. Only the editor's arrangement moves to the layout.

**Templates.** The blog, starter and portfolio templates' seeds declare layouts that match their entries' own pages, and their `-cloudflare` variants declare the same:

| Template  | `header`                                                                                   | `panel`                                 |
| --------- | ------------------------------------------------------------------------------------------ | --------------------------------------- |
| Blog      | `terms:tag`, `title`, `excerpt`, `bylines`, `publishedAt`, `readingTime`, `featured_image` | None                                    |
| Starter   | `featured_image`, `title`, `publishedAt`, `terms:category`                                 | `excerpt`, which only the listings show |
| Portfolio | `title`, `summary`, `client`, `year`, `terms:tag`, `url`, `featured_image`                 | `featured`                              |

A site already created from a template keeps the default until an admin or agent sets a layout, because seeds apply at setup.

**Personal sidebar layouts.** Stored layouts stay valid, and no stored layout is rewritten. The amended rules apply to layout sections and to sections the editor reveals.

**Older versions.** An older server ignores `editorLayout` in an update and returns 200, and rejects a transfer package whose collection record contains it. A seed that declares `editorLayout` needs a version that supports it.

**Changesets.** Minor versions of `emdash` and `@emdash-cms/admin`. The changeset lists the visible changes above and how to move a field back to the page.

**Other proposals.** The design pull request amends [Customizable admin sidebars](customizable-admin-sidebars.md) and [Editorial comments](editorial-comments.md) as described above.

## Security and privacy

Writing `editorLayout` needs `schema:manage`, which only Admins hold. The setting holds field slugs of the same collection, header parts, and group IDs and labels, all validated on write. A group label is plain text of at most 100 characters, rendered as text. No list can repeat an item and no group can be empty, so the setting's size is bounded by the number of fields and taxonomies.

The layout is presentation. It never decides whether a role can read or write a field. A field in the settings panel is as readable and writable through the content API as a field on the page.

The manifest already sends each collection's field definitions to every signed-in user of the admin. The resolved layout adds the same field slugs and the group labels, and no content.

No additional security or privacy surface.

## Performance

No public route reads the layout or gains a query. The registry's collection reads return one more column.

The manifest resolves each collection's layout in memory from the collections, fields and taxonomies it already loads. It adds no query.

In the editor, the header reads the entry's terms with the query keys the Taxonomies section uses, one request per taxonomy the header shows. While that section is mounted, the two share the requests. While it isn't, because the user has hidden it or the sheet is closed, the header makes them itself. These are admin requests.

## Failure handling

- **Invalid stored layout.** The resolver ignores references and shapes that fail its checks. A column value that isn't a JSON object counts as no setting.
- **Rejected write.** The stored setting is unchanged. Content Types shows the server's message and keeps the previous layout.
- **Field deleted without pruning.** The resolver ignores the stale name and drops a group left empty. The name stays in the stored setting until a write replaces that key, and `export-seed` leaves it out.
- **Migration retry.** The migration checks for the column before adding it, so it can run again after a lost response on D1.
- **Blocked save.** The editor reveals the first invalid field, including one in a closed panel, a closed sheet or a hidden section.

## Verification

- **Resolver unit tests.** A table with one row per shipped collection shape: the blog, starter and portfolio templates' collections with the headers their seeds declare, the default seed's Posts and Pages, the marketing template's Pages, the fixtures whose body is named `body`, and a collection with no title or body. More rows cover a header without the title, `terms` together with `terms:tag`, `terms:<taxonomy>` for a taxonomy the collection doesn't have, `readingTime` without a body, a default header field that `panel` lists, a group holding the body, an empty group, a repeated group ID, a stale name, a wrong type, a field no list places, an unplaced body, an unknown key, and an item shape a later version might store.
- **Core tests on SQLite and PostgreSQL.** A layout round-trips through the update and get endpoints. Each key merges, `null` resets a key, and `editorLayout: null` clears the setting. A write that sends one key succeeds while another stored key holds a stale name. Moving a field between places in one write succeeds, and sending only one of the two keys fails with the two-places error. Each error in the table returns its message. Deleting a field, changing its type and setting `titleField` prune the setting, and deleting a group's last field removes the group. `listColumns` and `quickCreate` survive a layout write, and the layout survives an `admin` write.
- **Seed tests.** A seed with a layout validates, applies after its fields, and round-trips through `export-seed`, which leaves out stale names. A seed that names an undeclared field fails validation, and one that names `terms:tag` before its taxonomy exists passes. The blog, starter and portfolio seeds declare the headers their pages show.
- **MCP and CLI tests.** `schema_update_collection` and `emdash schema update` set a layout, the read-back matches, and a failed write returns the full message.
- **Admin component tests.** Header items render in the listed order. The title, header text and header image render without visible labels and keep their accessible names. Consecutive property rows form one block, a terms part next to them becomes a labelled row, and consecutive bylines, date and reading time share one line. Enter in the title focuses the next header field or the body. Empty header fields show their placeholders, and header parts follow the two emptiness rules. Groups render with their headings on the page and as their own sections in the panel. Details is absent when no ungrouped field is in the panel.
- **Content Types tests.** Dragging a field between areas sends one update with both keys. Adding and removing header parts works for each kind. Creating, renaming and removing a group keeps the fields in the area, a group with an Arabic label gets `group_1`, and renaming keeps the ID. Field order is unchanged after any arrangement.
- **Personal layout tests.** A saved order without the layout sections shows them after Publish, and the position of every other section is unchanged. A hidden layout section shows in a collection where it holds a required field and stays hidden where it doesn't. A hidden Taxonomies section shows while the header's terms link reveals it.
- **Browser tests.** Publishing with an empty required panel field while the panel is closed opens the panel and focuses the field, and the same at phone width opens the sheet. Publishing with an over-long value in a hidden group section shows the section. A `?field=` link to a panel field opens the panel. The pinned toolbar formats a selection in the body after focus has been in the title, and takes one Tab stop. A comment and a presence marker work on a property row and on a panel field.
- **Visual regression.** New baselines for the editor with a saved entry, a new entry and a closed panel, in light mode, dark mode and Arabic, for the blog and portfolio layouts.
- **Manual check.** An upgraded site with a saved personal sidebar layout and no `editorLayout` shows every field.

## Rollout and implementation

Three implementation pull requests, built as one stack. After the first alone, the API would accept a layout that the editor doesn't render, so the first merges only once the second is approved. All three merge before the next release is cut, because Content Types is how an admin moves a field the default placed in the header back to the page.

1. **Model and API.** The migration, the resolver, validation, the update and get endpoints, the manifest, MCP, the CLI command, seeds, export, transfer, the skills and the reference docs.
2. **Editor.** The field frame, the reveal operation, the header, the page, the panel sections, validation order, the revision view, and the personal sidebar rules. The blog, starter and portfolio seeds declare their headers.
3. **Content Types.** The three areas, header parts, groups, dragging and the Show in menu.

A behavior-preserving refactor that extracts the field frame from `ContentEditor.tsx` can merge before this RFC is accepted.

There is no feature flag. The editor layout applies to every collection once the three changes are released.

## Alternatives

- **A `placement` key in each field's `options`.** The prototype used this. Field updates replace `options` as a whole, so any script that updates a field's options removes its placement. Blocks fields reject unknown options, the manifest replaces a select field's `options` with its choices, and a plugin widget's own options share the object. An order or a group across fields would also need a tie-break.
- **A key in the collection's `admin` settings.** An `admin` update replaces the whole object, and `parseCollectionAdmin` drops keys it doesn't know, so a layout stored there can be removed by an unrelated write.
- **Named roles, such as a summary and a cover.** An earlier draft of this RFC gave the header two roles. The role names didn't match the fields' own labels, and roles couldn't follow a template's header order or hold the portfolio's client, year and website.
- **Title, summary and body as one document,** as the New York Times' Oak editor stores its headline, byline and summary inside the story. Storing EmDash's title and excerpt inside the body would change stored content and the content API, which themes, SEO, search and the content list read. Joining the fields into one document only while editing would keep storage, but needs reworking co-editing, field widgets, per-field validation, `?field=` links and comments, to gain one undo history and selection across the title and the body. This layout describes where fields show, not how the editor is built, so it doesn't rule that out later.
- **Reading the header from the template.** The admin can't read a theme's code at runtime. Reading a rendered page needs a published entry with a URL, and fails for drafts, new entries and collections without routes.
- **Copying the theme's columns.** The middle column shares the screen with the settings panel and the comments margin, and a theme's columns stack on a phone anyway.
- **Layout presets per collection,** such as Article and Page. A preset can't say that a product's SKU is metadata or follow a template's order.
- **A separate layout resource per content type,** as Contentful has. A resource apart from the schema drifts from it when fields change, and needs its own endpoints and seed format.
- **Opt-in per collection.** Existing sites would keep the form until someone changed a setting, and the admin would carry two editors with no end date.
- **Placement per user.** Team members would see different forms for the same entry. None of the products reviewed offers it.

## Drawbacks

- Every site sees a different editor after upgrading, on a minor release.
- The default header follows the blog template. A site whose template orders its header differently sees the blog order until an admin or agent sets `header`.
- Nothing checks that `header` matches the template. A template change has to update `header` in the same change.
- Once Content Types or an agent sets `header`, it stops following the default, so a taxonomy assigned to the collection later doesn't appear in the header until someone adds it.
- The title always shows in the header, even for templates that show it only in the page's `<title>`, such as the marketing template.
- A collection has two related properties, `editorLayout` and `resolvedEditorLayout`. Writing the second fails with a message that names the first.
- The editor's order and field order can differ once a layout is set.
- `titleField` is documented as the content list's Title column. It also decides the editor's heading, which the editor already does today.
- Below 1680px, a panel field and its comment thread can't be seen at the same time.

## Open questions

- **Should a site have a way back to the form?** This RFC proposes none. If Maintainers want one, a single site-wide setting kept for a fixed number of releases costs less than a setting per collection.
- **Should header parts be allowed after the body,** for templates such as the starter that show tags at the end?
- **Is "Details" the right heading for the section of ungrouped panel fields?**
