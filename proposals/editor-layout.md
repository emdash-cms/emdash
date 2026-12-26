---
title: Editor layout
type: rfc
status: implemented
authors:
  - Noah Pham (@khoinguyenpham04)
champion: Noah Pham (@khoinguyenpham04)
sponsor: Noah Pham (@khoinguyenpham04)
discussions:
  - https://github.com/emdash-cms/emdash/discussions/5200
created: 2026-11-30
---

# Editor layout

## Summary

Each collection gets an editor layout setting that arranges the content editor into three places:

- The **header** shows the title, other fields, and the entry's terms, bylines, publication date and reading time. They appear in the order the template's page shows them above the body, and writers edit them where they appear.
- The **page** shows the body and the other content below the header.
- The **settings panel** holds what the entry's own published page doesn't show, such as flags, IDs and internal notes. The outline, the SEO fields and the revisions each have a tab of their own there.

Fields on the page and in the settings panel can be grouped into named sections. Every field keeps its own name and label.

A collection without a layout gets a default. When it has a `text` field named `excerpt` or an `image` field named `featured_image`, as posts do, its header follows EmDash's blog template: those fields show with the title, terms, bylines, date and reading time. In any other collection, such as pages, the header shows the title and the entry's terms. Every other field shows on the page in field order.

Admins arrange the layout in Content Types by dragging fields within or between places, or with each field's **Show in** menu. Agents and scripts set the layout through the schema API, MCP, the CLI and seed files, and read back where every field shows and which header parts don't show, with the reason. EmDash's templates ship layouts that match their own pages. Each user's personal sidebar layout keeps working inside the collection's layout.

## Problem and user case

The content editor has two columns. The settings panel (called the editor sidebar in [Customizable admin sidebars](customizable-admin-sidebars.md)) holds the entry's metadata: publishing, URL and language, ownership, bylines, translations, taxonomies, SEO, plugin panels, the outline and revisions. The middle column renders every schema field as a labelled control in schema order.

Writers get a form where they expect a page:

- The title is a boxed input with a "Title" label.
- In the default Posts collection, Excerpt is a text box below the body, although the blog template shows it under the title.
- Who wrote the entry, when it was published and how it is tagged show only in the settings panel. With the panel closed, the page shows none of them.

Templates differ in what they show above the body and in what order, and the editor has no way to match them:

| Template  | Above the body                                                               | File                                              |
| --------- | ---------------------------------------------------------------------------- | ------------------------------------------------- |
| Blog      | Tags, title, excerpt, bylines with the date and reading time, featured image | `templates/blog/src/pages/posts/[slug].astro`     |
| Starter   | Featured image, title, date, categories                                      | `templates/starter/src/pages/posts/[slug].astro`  |
| Portfolio | Title, summary, client, year, disciplines, website, cover image              | `templates/portfolio/src/pages/work/[slug].astro` |

Schema owners can't mark a field as metadata or group related fields. A "Show on home page" switch or an external ID renders in the middle column next to the content.

The editor looks up special fields by name in separate places. The body is a Portable Text field named `content` (`ContentEditor.tsx`, `editor-sections.ts`, `RevisionViewCanvas.tsx`). The featured image treatment applies to a field named `featured_image` (`ContentEditor.tsx`, `RevisionFieldValue.tsx`). A collection whose body is named `body`, as in the `emdash-cli` skill and end-to-end fixtures, gets no outline or document styling.

Agents have little control over how a collection appears in the admin. No MCP tool writes a collection's `admin` settings, such as `listColumns`. The CLI has no command to update a collection, so an agent using the CLI can't set `titleField` either.

Other products solve the same problem with one layout per content type. Notion applies [one layout per database](https://www.notion.com/help/layouts), keeps the title in a heading that can't be removed, and shows chosen properties as rows under it. Craft stores [one field layout per entry type](https://craftcms.com/docs/5.x/system/fields.html) with tabs of fields. Contentful keeps an [editor interface](https://www.contentful.com/developers/docs/extensibility/app-framework/editor-interfaces/) per content type, which its Management API reads and writes. WordPress has no admin screen for layout, and custom fields land in a meta box area [below the content](https://github.com/WordPress/gutenberg/issues/84587) where writers miss them.

The [prototype](https://emdash-editor-page-layout-prototype.gifted-market-6ca.workers.dev) demonstrates the editor with sample content. It predates groups, header property rows and the Content Types layout screen, and includes a hover row that this proposal drops.

## Example

The portfolio template's Projects collection has these fields, in order: `title` (string), `featured_image` (image), `summary` (text), `client` (string), `year` (string), `url` (url), `featured` (boolean), `content` (Portable Text), `gallery` (repeater). Its only taxonomy is `tag`, labelled "Disciplines". The project page shows the title, summary, client, year, disciplines and website, followed by the cover image. It never shows `featured`, which the home page uses to pick projects.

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

An agent sets the same layout on a running site with `schema_update_collection`, sending `{ "slug": "projects", "editorLayout": { ... } }`. The response and any later `schema_get_collection` call return both the setting and the resolved layout:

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

A writer who opens a project sees the pinned toolbar, the title as a heading, and the summary as lead text. Below them, four property rows show Client, Year, Disciplines and Website, each with its control. The cover image, the body and the gallery follow. Featured shows under **Project details** on the settings panel's Details tab, after Publish.

An admin sets up the same layout in Content Types. They drag Summary, Client, Year and Website into the Header area, add Disciplines with **Add to header**, and drag Featured into the Settings panel area.

Groups collect related fields. A shop's Products collection could keep the internal SKU and stock count together in the settings panel:

```json
{ "panel": [{ "id": "inventory", "label": "Inventory", "fields": ["sku", "stock"] }] }
```

## Goals

- The editor shows what the published page shows, in the same reading order, whether the settings panel is open or closed.
- A writer edits everything the published page shows above the body where it shows, on a new entry as well as a saved one.
- A template sets its header in one place, and changing that setting updates the editor.
- EmDash's own templates declare headers that match their pages.
- A schema owner arranges a collection's editor: which fields the published page shows and which it doesn't, their order, and named groups.
- A collection without a layout gets a default that matches EmDash's own posts and pages with no configuration.
- Agents set the layout with one call, get an error that names the field and the fix, and read back where every field shows and why a header part they asked for doesn't.
- Every field keeps its own name and label, and the layout adds no extra field names.
- The layout never hides a field, and it leaves stored content, content API responses and published pages unchanged.
- A user's personal sidebar layout can't hide a required field.
- The setting can later describe field widths, read-only fields, conditions and per-role visibility without reshaping stored layouts.

## Non-goals

- Field widths, read-only or hidden fields, conditional fields and per-role visibility. [Room to grow](#room-to-grow) reserves their shape.
- Header parts after the body, such as the starter template's tags.
- Copying a theme's columns or exact positions. The editor shows one column in reading order, and Preview shows the exact page.
- Reading the header from the theme's code or from a rendered page.
- A blocks field as the body. A blocks field renders on the page as it does today.
- Per-entry layouts and per-user placement.
- Changing the SEO description fallback, which reads the field named `excerpt` on public routes.
- Changing where the WordPress importer puts imported custom fields.
- Changing any theme or the published page.

## Detailed design

### Places

A field shows in exactly one place.

| Place          | Shows                                                                     | Accepts                                                                                                |
| -------------- | ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| Header         | The title and what the template's page shows above the body, in its order | The title field, header parts, and fields of every type except `portableText`, `blocks` and `repeater` |
| Page           | The body and the other fields, in order                                   | Groups, and any field except the title                                                                 |
| Settings panel | Sections after Publish, for what the entry's own page doesn't show        | Groups, and fields of every type except `portableText`, `blocks` and `repeater`                        |

The title always shows in the header, even when a template shows it only in the page's `<title>`. The body always shows on the page. Neither the header nor the settings panel accepts rich text, blocks or repeater fields. The header is a reading-width column, and the settings panel is 320px to 480px wide (`EDITOR_SETTINGS_MIN_WIDTH_PX` and `EDITOR_SETTINGS_MAX_WIDTH_PX` in `ContentEditor.tsx`).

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

`terms`, `terms:<taxonomy>`, `bylines`, `publishedAt` and `readingTime` are header parts. A taxonomy name in `terms:<taxonomy>` uses the field slug format. No header part can share a field's name, because field slugs use only lowercase letters, digits and underscores, and `terms` and `bylines` are reserved (`RESERVED_FIELD_SLUGS` in `schema/types.ts`). Templates use the same data names (such as `post.data.terms` and `post.data.bylines`), and `publishedAt` is already the editor's settings link for the publication date.

Neighbouring items combine:

- A run of consecutive property rows and terms parts forms one block, like a list of properties, when it includes at least one property row. For example, `client`, `terms:tag` and `terms:category` form one block of three rows.
- In a block, a terms part becomes a row with the taxonomy's label, and `terms` gives each taxonomy its own row. Anywhere else, a terms part renders as a line of chips.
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

The setting has no title key of its own, because `titleField` already names the title field.

The setting is stored as JSON in a new nullable `editor_layout` column of `_emdash_collections`. The stored object holds only the keys that were set.

### Defaults

| Key      | Default                                                           |
| -------- | ----------------------------------------------------------------- |
| `header` | One of the two headers below                                      |
| `body`   | A Portable Text field named `content`, otherwise one named `body` |
| `page`   | Every field not in the header or settings panel, in field order   |
| `panel`  | Nothing                                                           |

A collection with a `text` field named `excerpt` or an `image` field named `featured_image` holds posts, whose page credits and dates them. Its default header is `terms`, the title, `excerpt`, `bylines`, `publishedAt`, `readingTime` and `featured_image`, in that order. This is the blog template's order, using `terms` where the template shows tags.

Any other collection's default header is `terms` and the title. EmDash's own page templates show nothing but the title above the content.

Any field listed in `page` or `panel` is left out of the default header. Moving `excerpt` to the page doesn't remove the bylines, the date or the reading time, because the collection still has the field.

### The title

The title is the field named by `titleField`, or a field named `title` when `titleField` isn't set. Following the editor's existing rule, that field acts as the title only when its type is `string` or `slug`. Otherwise, the collection has no title, and a `text` field named by `titleField` stays an ordinary field.

### Resolving a layout

One function in `packages/core` resolves a collection's layout from `titleField`, `editorLayout`, taxonomies and fields (in field order). It never fails, and the manifest, schema API and MCP all return its result, `resolvedEditorLayout`.

1. **Title.** Resolved using the rule in [The title](#the-title).
2. **Body.** When `body` is `false`, the collection has no body. When `body` names a Portable Text field that has no custom widget and isn't the title, that field is the body. Otherwise, the default applies to fields that pass the same checks.
3. **Header.** When `header` is set, take each item in order that is the title, a field the header accepts, or an applicable header part. `terms` applies when the collection has a taxonomy, `terms:<taxonomy>` when it has that taxonomy, and `readingTime` when it has a body. When `header` isn't set, use the default header without any field listed in `page` or `panel` and without parts that don't apply. In either case, keep only the first occurrence of a repeated item, and put the title first if the list omits it. When both `terms` and `terms:<taxonomy>` appear, keep `terms` at its position and drop `terms:<taxonomy>`. When `header` is set, record each part that doesn't apply in `notShown`.
4. **Settings panel.** When `panel` is set, take each item in order, keeping only the first occurrence of a repeated field. Keep a field if the settings panel accepts it and the header doesn't hold it. Keep only the fields in a group that pass the same checks, and drop any group left empty.
5. **Page.** When `page` is set, take each item in order, keeping only the first occurrence of a repeated field and applying the same field and group checks against the page's rules and skipping fields placed in steps 3 and 4. Skip the body if it is listed in a group. Place an unplaced body first on the page, then append the remaining unplaced fields after the listed items in field order. When `page` isn't set, include every field not placed in an earlier step, in field order, with the body at its own position.

For each key, `source` is `"explicit"` when the setting provides that key and `"default"` otherwise.

`notShown` lists each header part that `editorLayout.header` names and the header leaves out, as `{ item, reason }`. It is absent when there is nothing to report, so it adds nothing to most responses or to the manifest. The reason says what is missing and what would work:

| Part                                                                 | Reason                                                                                                                       |
| -------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `terms:tags`, when no taxonomy has that name                         | `There is no taxonomy named "tags". This collection has: category, tag.`                                                     |
| `terms:tag`, when that taxonomy doesn't apply to the collection      | `The taxonomy "tag" isn't assigned to this collection. Add the collection to that taxonomy's collections to show its terms.` |
| `terms`, when no taxonomy applies to the collection                  | `This collection has no taxonomies. Add it to a taxonomy's collections to show its terms.`                                   |
| `terms:tag`, stored next to `terms`                                  | `"terms" already shows every taxonomy.`                                                                                      |
| `readingTime`, when a Portable Text field exists but isn't the body  | `This collection has no body to measure. Set editorLayout.body to its Portable Text field: description.`                     |
| `readingTime`, when there is no Portable Text field                  | `This collection has no body to measure. Add a Portable Text field named "content".`                                         |
| `readingTime`, when `content` is also taken by another kind of field | `This collection has no body to measure. Add a Portable Text field and set editorLayout.body to it.`                         |
| `readingTime`, when `body` is `false`                                | `This collection has no body, because editorLayout.body is false.`                                                           |

The resolver ignores anything it can't use: a name that fails a check, an unknown key, a repeated group ID, or an unknown item shape. A field inside an unknown item shows on the page. This keeps the editor working when an older Worker deletes a field during a deploy, when a write fails partway on D1 (where the registry has no real transaction), or when a later version stored an item shape this version doesn't support.

### Reading and writing

**Schema API.** `PUT /_emdash/api/schema/collections/{slug}` accepts `editorLayout` and requires `schema:manage`, like every other collection setting.

| Value sent                   | Effect                                                                                           |
| ---------------------------- | ------------------------------------------------------------------------------------------------ |
| `editorLayout` omitted       | No change                                                                                        |
| A key omitted                | That key is unchanged                                                                            |
| A key set to a list or value | That key is replaced                                                                             |
| A key set to `null`          | That key is removed, and its default applies again. `titleField: null` works the same way today. |
| `editorLayout: null`         | The whole setting is removed                                                                     |

The server validates only the keys sent in the request, checking them against the collection's fields and the stored values of the remaining keys. Unsent keys stay untouched in storage, including unknown keys or item shapes from a later version. Validation also skips unknown stored items. To move a field between places, send both keys in one write.

Validation accepts `terms` whether or not the collection has a taxonomy, and accepts `terms:<taxonomy>` whether or not that taxonomy exists or belongs to the collection. Seeds rely on this because they set the layout before creating taxonomies. Validation also accepts `readingTime` without a body. While a part doesn't apply, the resolver leaves it out of the header and says why in `notShown`, both in the response to the write and in every later read. The part shows as soon as it applies.

Collection creation rejects `editorLayout` because the fields don't exist yet; create omits `titleField` for the same reason. Both the create and update body schemas declare `editorLayout` and `resolvedEditorLayout` so the server raises explicit validation errors instead of stripping those keys as unknown.

Every response that returns a collection includes `editorLayout` when set. Single-collection `GET` and `PUT` responses always include `resolvedEditorLayout`. The admin manifest includes `resolvedEditorLayout` for each collection, computed from the fields and taxonomies it already loads.

Three other writes keep the stored setting valid:

- Deleting a field removes it from every list and group in the same write that clears `titleField` and `dateField`, and removes any group left empty.
- Setting `titleField` to a `string` or `slug` field removes that field from `page` and `panel`.
- Changing a field's type to one its current place doesn't accept removes it from that place, so it shows on the page.

**Errors.** Validation failures return 400 with code `INVALID_EDITOR_LAYOUT`. The message includes the full explanation because MCP clients may not show error details.

| Cause                       | Message                                                                                                                                                                      |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Unknown name in the header  | `editorLayout.header "tags" is not a field on "posts" or a header part (fields: title, excerpt, content; parts: terms, terms:<taxonomy>, bylines, publishedAt, readingTime)` |
| Unknown field               | `editorLayout.panel "featurd" is not a field on "posts" (fields: title, excerpt, content)`                                                                                   |
| Type a place doesn't accept | `editorLayout.panel cannot include "gallery": rich text, blocks and repeater fields need the page's width (got "repeater")`                                                  |
| Title outside the header    | `editorLayout.panel cannot include "title": it is the title field and always shows in the header`                                                                            |
| Header part elsewhere       | `editorLayout.page cannot include "terms:tag": header parts show only in the header, and the settings panel already has the entry's terms, bylines and date`                 |
| Body in a group             | `editorLayout.page group "intro" cannot include "content": the body can't be in a group`                                                                                     |
| Wrong body type             | `editorLayout.body "layout" must be a Portable Text field (got "blocks")`                                                                                                    |
| Unknown item                | `editorLayout.panel item 1 is not a field slug or a group like {"id":"inventory","label":"Inventory","fields":["sku","stock"]}`                                              |
| Overlapping terms           | `editorLayout.header lists "terms" and "terms:tag"; "terms" already includes every taxonomy`                                                                                 |
| One field in two places     | `"excerpt" is in both editorLayout.header and editorLayout.panel; a field can have only one place`                                                                           |
| Repeated item               | `editorLayout.panel lists "client" twice`                                                                                                                                    |
| Invalid group ID            | `editorLayout.panel group id "Project Info" must use lowercase letters, digits and underscores, starting with a letter`                                                      |
| Repeated group ID           | `editorLayout has two groups with the id "inventory"`                                                                                                                        |
| Empty group                 | `editorLayout.panel group "inventory" has no fields`                                                                                                                         |
| Unknown key                 | `editorLayout.columns is not supported by this version of EmDash (supported: header, page, panel, body)`                                                                     |
| Writing the resolved layout | `resolvedEditorLayout is read-only. Set editorLayout instead.`                                                                                                               |
| Set on create               | `Set editorLayout after the collection's fields exist, with an update.`                                                                                                      |

**MCP.** `schema_update_collection` accepts `editorLayout` under the same rules. Both `schema_get_collection` and `schema_update_collection` always return `resolvedEditorLayout`, and include `editorLayout` when set. The tool description states the rule in [Guidance for agents](#guidance-for-agents).

**CLI.** `emdash schema update <collection>` is a new command that calls the update endpoint, accepting `--editor-layout <json>` and `--title-field <slug>`. `emdash schema get` prints `editorLayout` and `resolvedEditorLayout`. Both print a warning for each entry in `notShown`. Because an older server ignores `editorLayout` and still returns 200, the command fails with `This site's EmDash version does not support editor layouts.` if the response has no `resolvedEditorLayout`.

**Seed files.** A seed collection accepts `editorLayout`, validated against the collection's declared fields using the same rules. When the seed declares taxonomies, validation also resolves the layout against them and warns about each header part that wouldn't show. Applying a seed sets `editorLayout` after the fields exist, in the same step that sets `titleField` and `dateField`. A seed that declares `editorLayout` replaces the collection's whole layout setting, including when updating an existing collection. A seed that omits `editorLayout` leaves the setting unchanged. When set, `emdash export-seed` writes `editorLayout` without items that fail the resolver's checks so the exported seed validates.

**Transfer.** The transfer format's collection record gains an optional `editorLayout`, written when the setting is set.

### The header

When the collection has a body, the body's toolbar stays pinned to the top of the middle column as the page scrolls. It always acts on the body. It comes first in the tab order as a single stop, and the arrow keys move between its buttons.

The header reads in the direction of the entry's language, not the admin's, and renders its items in order:

- **Title.** A large heading with no border and no visible label, or a smaller one in a collection without a body. Its accessible name is the field's label. A long title wraps and can't contain a line break. An empty title shows the placeholder "Untitled". Enter, or the down arrow at the end of the title, moves focus to the next header field or the body. Length errors show under the title as they do today.
- **Text field.** Lead text with no box and no visible label. Its accessible name is the field's label. It keeps its `required` flag, length limits and error messages. When empty, it shows a faint placeholder built from its label, such as "Add excerpt…".
- **Image field.** The image at the column's width and its own aspect ratio, up to 28rem tall. Replace, Edit and Remove appear over the image on hover and on keyboard focus, and stay visible on touch screens. When empty, it renders as a faint one-line control built from its label, such as "+ Add featured image". It keeps its `required` flag and error message.
- **Property row.** The field's label on the start side and its control on the end side, as compact as the control allows. The required mark and errors show in the row. A trusted plugin field widget gets `minimal`, which today's widgets use to leave out their own label. For a sandboxed widget, the row's label replaces the label the host draws today. An empty control shows a faint "Empty" placeholder when the control supports placeholder text.
- **Terms.** A line of chips, each with a remove button, followed by an add button that opens a menu of terms. When the entry has none, the line is a prompt that names the taxonomies, such as "+ Add tag" or "+ Add category or tag". Inside a property block, a row with the taxonomy's label holds the chips, and an empty row shows "Empty", which opens the same menu.
- **Bylines.** Each person's avatar and name with a remove button, followed by the same add button, or "+ Add byline" when the entry has none. Writers reorder bylines by dragging them or with the keyboard, and readers see that order. The automatic byline from the entry's owner has no remove button. A byline the writer adds goes after it, and both have a remove button from then on.
- **Date.** The publication date opens the publication date dialog, and a scheduled date opens the schedule dialog. A scheduled date shows its time too. The publication date shows only the day, as the page does. An entry with neither shows "Not published yet", which opens the schedule dialog when the entry can be scheduled. Both dialogs open with focus on the chosen day. The schedule dialog can also remove the schedule.
- **Reading time.** Text that appears with the first word typed. It shows next to a byline or the date, because on its own it would start the line then and push the page down. When it is the only part between two other header items, the line keeps its height from the start instead.

Consecutive bylines, date and reading time share one line, as described in [Header items](#header-items).

Every empty item except the reading time keeps its place, so adding the first value doesn't move the page.

**Opening.** The editor reads the header's terms while the entry loads and opens once both are in, so the title stays where it is. When the terms take more than a second longer than the entry, the editor opens without them.

**The menu.** Terms and bylines use one menu, with a search field and a list of options. It stays open while the writer picks. A chosen option stays in the list with a check mark, and picking it again removes it. Typing its full name and pressing Enter keeps it. Search ignores case and accents. In the terms menu, options are grouped by taxonomy under headings that stay in view, and a child term is indented under its parent. With several taxonomies, a row above the search shows all of them or only one. The left and right arrow keys change it while the search is empty. The byline menu lists people by name, searches the server and links to the Bylines section for roles and profiles. Options with the same name also show their slugs. A user who can manage taxonomies or bylines can create one from the search text, in the menu's last row. A new term goes to the taxonomy shown, or to the first flat one while all of them are shown, and the row names it. The settings panel's term and byline pickers look the same.

A new term shows as a chip with a spinner while it is created, and the writer can already type the next one. A name typed before the options have loaded shows the same way until it is looked up. That chooses the option with exactly this name, or creates one when no option is like it. A name that could mean several options goes back to the search field, or into a message in the menu while the writer is typing another one.

Loading, no matches, a failed search, a failed create and a list too long to show in full each have their own message. A list that is cut still shows every taxonomy.

**Saving.** The header and the settings panel's Taxonomies section share one state for each entry and taxonomy, so a change in either shows in both. Terms save at once, as they do in the settings panel today. A toast says so only when the entry is live, because readers then see the change before **Publish changes**. Changes to one entry that follow each other closely share one toast, and another entry gets its own. On a new entry, chosen terms stay with the draft and go in the create request's `taxonomies`, which the API applies in the same transaction. A term still being created then, or chosen while the request runs, is saved right after it. A save that takes a moment shows "Saving..." in the editor bar, and closing the tab before it finishes asks first, also once the writer has moved on to another page. Bylines save the way the settings panel saves them.

**Keyboard.** The Tab order follows the page. Terms and bylines are one Tab stop each. The arrow keys move between chips, Delete or Backspace removes one, and focus moves to its neighbour. Ctrl+Z or Cmd+Z on the chips or in the empty search field takes back the writer's last action in that control, such as adding a pasted list, and leaves another person's changes alone. The down arrow at the end of a header text field moves on to the next text or the body, and the up arrow at the start moves back. Enter at the end of a lead text moves on the same way. Anywhere else in a lead, Enter breaks the line, and Shift+Enter always does. A new entry opens with the cursor in the title on wide screens with a mouse.

**Permissions.** A user who can't edit the entry sees chips, names and dates without controls. A user who can edit it but can't manage taxonomies can choose terms and can't create them. Bylines are editable for the roles that have the Bylines section.

A collection with no title has no heading. A collection with no body has no pinned toolbar, Outline section, word count or reading time. The Outline section's availability check, which looks for a field named `content` today, reads the resolved body.

### The page

The page renders its items in order below the header. Every field except the body keeps a visible label, as today. A group renders its label as a heading above its fields.

A collection with neither a title nor a body renders its fields as a form. No field is hidden when it is empty.

### The settings panel

The panel has up to four tabs: **Details**, **Outline**, **SEO** and **Revisions**. A tab exists only when its section does, and a panel with one tab shows no tab strip.

- **Details** holds everything an editor sets: Publish, the layout's sections, URL and language, ownership, bylines, translations, taxonomies and plugin panels. A plugin's panel is never behind a tab of its own. Move to Trash and the link that customizes the sidebar come last on this tab.
- **Outline**, **SEO** and **Revisions** each show one section. The tab names the section, so it has no visible heading and no collapse control. Outline and Revisions mount when their tab is first opened, so Revisions fetches nothing before then. SEO mounts with the panel, because it gathers the edits a plugin makes to its text into one save. A tab keeps its state once it has mounted, and the open tab stays open when the screen gets narrow enough for the sheet. Another entry opens on its own first tab.

The strip stays at the top of the panel as the panel scrolls and keeps one height. On phones it shares its row with the sheet's close button, and **Save draft** stays under them on every tab. The strip is a `tablist`, the arrow keys move between tabs, and each tab controls a labelled `tabpanel`.

Ungrouped panel fields appear together in a section with ID `details`, keeping their order from `panel` wherever they appear in the list. The section's heading is the collection's singular label followed by "details", such as "Post details", so it doesn't repeat the tab's name. Each panel group gets its own section with ID `group:<id>` and the group's label as its heading. The `details` section comes first, followed by the groups in the order `panel` lists them. By default, these sections sit directly after Publish.

These sections render their fields with the same field frame as the page. A `text` field starts at three rows unless it sets `rows`. A section shows only when it has fields.

### Field frame and revealing a field

One field frame wraps every field in every place, including property rows. It owns:

- the control's `id`, `field-<slug>`;
- the label, visible or visually hidden, with the required mark, the help text and the error;
- the comment control and the co-editing presence marker; and
- the `data-editorial-field` and `data-co-editing-field` attributes.

In the settings panel, a field's comment control sits at the end of its label. In the header and on the page, it sits in the margin beside the field's first line, where it takes no width from the text. On a header image, it joins the actions over the image. The control shows on hover, on keyboard focus, on touch screens, and whenever the field has an open thread. The names of other people in a field show at the end of its label, or above its first line when the label is hidden. The body keeps today's behavior and has no field comment control.

One operation reveals a field or a settings panel section. Given a field slug or settings alias, it looks up the field's place in the resolved layout. For a panel field, it opens the settings panel (or the sheet on small screens), selects the tab that holds the field's section, scrolls to the field and focuses it. A soft background tint marks what was revealed and fades after about a second, without moving anything. With reduced motion, the tint appears and disappears without fading. If the user has hidden that section, the reveal shows it until the entry is closed without changing the saved personal layout. The byline menu's **Roles and profiles** button reveals the Bylines section the same way.

`?field=` links, visual editing links, validation and the header all use this operation. The settings aliases `publishedAt`, `bylines`, `slug` and `seo` keep working, with `taxonomies` added. A field whose slug matches an alias still takes precedence over the alias.

### Validation

Validation rules don't change, and every field is validated wherever it shows. The editor checks field values against their definitions rather than rendered controls. A missing required field, a length limit or an invalid URL is caught even in a closed panel, an unmounted sheet or a hidden section. When a save or publish is blocked, the editor reveals the first invalid field in display order: the header, the page, then the settings panel sections in the user's order.

### Personal sidebar layout

[Customizable admin sidebars](customizable-admin-sidebars.md) lets each user order and hide settings panel sections. Details (`details`) and group sections (`group:<id>`) join them as layout sections and appear on **Settings → Personal → Sidebars**, where Details reads "Entry details" because its heading in the panel names the collection. When groups across collections share an ID, they share one row there, using the label from the first of those collections in default navigation order. Outline, SEO and Revisions keep their rows on that page, which says that they open as tabs. The user's order sets the order of the tabs, with Details in the place of the first visible section it holds. An entry opens on the first tab, and hiding one of these sections removes its tab. This RFC amends three rules of that proposal in the same design pull request:

- **Order.** When a saved order omits a layout section, that section goes directly after Publish: Details first, then groups in the order `panel` lists them. Under the current rule, an unlisted section sorts after every listed section, which would put Details below Revisions for any user who has moved a section. Other sections keep the existing rule.
- **Hiding.** A hidden layout section still shows in a collection where it holds a required field.
- **Revealing.** When the editor reveals a field or section inside a hidden section, that section stays visible until the entry is closed.

Publish stays the only section that can never be hidden. Users can't move fields between places; the collection sets field placement.

### Content Types

A collection's field list becomes its editor layout. It has three areas (**Header**, **Page** and **Settings panel**), with each field in the area where it shows. Each row keeps the field's own label and type.

- **Header parts.** The Header area also includes rows for its header parts: **Taxonomies** for `terms`, the taxonomy's own label for `terms:<taxonomy>`, and **Bylines**, **Publication date** and **Reading time**. Each part's menu removes it from the header. **Add to header** lists the parts not already in the header: each of the collection's taxonomies (when `terms` isn't present), Taxonomies (when no `terms:<taxonomy>` is present), bylines, publication date, and reading time (when there is a body). A part in `notShown` keeps its row where `header` lists it, marked **Not shown** with its reason, so rearranging the header doesn't drop it.
- **Fixed rows.** The title's row stays in the Header area. The body's row stays in the Page area and outside groups.
- **Dragging.** A row moves within an area, into another area, or in and out of a group. A group moves within its area, or between Page and Settings panel when the target place accepts all its fields. Keyboard users move rows and groups with the same controls they use today.
- **Show in menu.** Each field row has a **Show in** menu with **Header**, **Page** and **Settings panel**, each offered when that place accepts the field. The menu also has a **Group** submenu that lists the groups in the field's area, and **New group**.
- **Groups.** The Page and Settings panel areas each have an **Add group** button that prompts for a label. The group's ID is built from the label using lowercase ASCII letters, digits and underscores. If that leaves nothing, it falls back to `group_1`, `group_2` and so on. If the ID is taken, `_2`, `_3` and so on are appended. Renaming a group keeps its ID because personal sidebar layouts store it. A group's menu renames or removes the group; removing a group keeps its fields in the area.

Each change sends one collection update. Each modified key carries all items shown in that area, and the field list renders the resolved layout from the response. When an update fails, the field list shows the server's message and keeps the previous layout.

The field list arranges the editor layout and no longer changes field order. Field order still sets the default page order, and the schema API still returns fields in that order. The field reorder endpoint keeps working.

The field editor dialog is unchanged. The [block type editor](block-type-editor.md), which reuses that dialog for a block's fields, is unaffected.

### Other editor features

- **Editorial comments.** [Editorial comments](editorial-comments.md) puts a comment control beside each field label. This RFC amends that sentence for fields with a hidden label, as described in [Field frame and revealing a field](#field-frame-and-revealing-a-field). Property rows and panel fields have the same comment control. The comments margin already lists threads on fields outside the page at the top of its column, so panel field threads appear there. Below 1680px, as today, the margin and the settings panel don't show together: opening the margin from a panel field closes the panel, and reopening the panel closes the margin.
- **Co-editing.** Fields bind to the room by slug, so a field's place doesn't change how it syncs. Terms and bylines don't save through the room, so they stay editable in the header while the room moves edits it can't merge to a recovery revision and the fields are read-only. Someone who can no longer edit the entry sees them without controls. Presence shows on the field wherever it is.
- **Revision view.** The revision view lists fields in editor order: header fields, page fields, then settings panel fields. Its two name checks (`content` and `featured_image`) instead read the resolved body and the header's image fields.
- **Read-only users.** The layout is the same. Fields are disabled, and terms, bylines and the date have no controls.
- **Small screens.** The settings panel is a sheet below the `lg` breakpoint. Panel fields render in the sheet, and property rows stack the label above the control when the column is narrow.

### Localization and accessibility

Every string goes through Lingui, and the layout uses logical Tailwind classes. In right-to-left locales, a property row's label sits on the right. Fields keep their IDs and accessible names, so tests and links that find a field by label or ID keep working. Group headings are real headings, and panel group sections are labelled by their headings. The Outline, SEO and Revisions sections have no visible heading and keep an accessible name. The implementation is checked in Arabic, in dark mode and at phone width.

### Plugins

Plugin APIs don't change. A field widget renders in any place with the props it gets today, and with `minimal` in a property row. Plugin panels keep their position and contract. A plugin that creates fields sets their place through the schema API.

### Guidance for agents

The `building-emdash-site` skill, the seed file reference and the MCP tool description teach one rule:

> List in `header` what the entry's own page shows above the body, in the same order, using field slugs and the header parts `terms`, `terms:<taxonomy>`, `bylines`, `publishedAt` and `readingTime`. Keep the body and the rest of that page's content on the page. Put what that page doesn't show (such as flags, IDs, internal notes and fields used only in listings) in the settings panel, and group related fields. When you change the template, update the layout in the same change.

The guidance also says that the settings panel always holds the entry's terms, bylines and date, so an agent knows where the ones it leaves out of `header` went. It tells agents to read `resolvedEditorLayout` after a write: `notShown` explains what didn't show, and a site on an older version returns no `resolvedEditorLayout`. The skill works through one template for each kind of page: an article, a landing page, and a product or project.

The `emdash-cli` skill documents `schema update`. The `creating-plugins` skill says that a field widget must fit a 320px column and honour `minimal`.

### Room to grow

The setting follows one grammar: a place is an ordered list of items, and an item is a field slug, a header part or a group. Later versions can accept an object for a field item and add keys to items without changing the meaning of stored layouts.

| Later                            | Shape                                                                                     |
| -------------------------------- | ----------------------------------------------------------------------------------------- |
| Field widths                     | `{ "field": "year", "width": "half" }`                                                    |
| Read-only and conditional fields | `{ "field": "sku", "readOnly": true, "when": { ... } }`                                   |
| Per-role visibility              | A `roles` key on a field item or a group. It tidies the screen and is not access control. |
| Header parts after the body      | A `footer` list with the same items as the header                                         |

On write, a server rejects unknown keys and item shapes; on read, it ignores them. A seed using a later shape fails with a clear error on an older server. A layout stored by a later version still renders on an older server, with fields from unknown items shown on the page.

## Compatibility and migration

**Stored data.** One migration adds the nullable `editor_layout` column to `_emdash_collections`, guarded by `columnExists` like the `nav_group` migration. Existing rows hold `NULL`, which means "defaults only". No content table changes. Older code ignores the column, so a rollback needs no data change.

**APIs.** The collection update body gains one optional property, and collection responses gain up to two. The content API, generated types and published pages don't change. The admin manifest gains one property per collection.

**Plugins.** No change.

**What an existing site sees after upgrading without a layout setting:**

- A `string` or `slug` title renders as a heading with no box or label, the body loses its visible label, and the toolbar is pinned to the top of the column.
- A `text` field named `excerpt` and an `image` field named `featured_image` move into the header, in the blog template's order.
- In a collection with either of those fields, the entry's terms, bylines, publication date and reading time show in the header, where writers can edit all but the reading time. In any other collection, the header shows the entry's terms and the title.
- In a collection without a Portable Text `content` field, a Portable Text field named `body` gains the body treatment: the outline, word count and document styling.
- The revision view lists the header's fields first.
- Outline, SEO and Revisions are tabs in the settings panel instead of sections, in the user's order.
- In Content Types, the field list shows the Header, Page and Settings panel areas, and dragging arranges the editor instead of changing field order.

Every field stays visible and editable under its own label, and keeps its ID, accessible name and `?field=` link. An admin can return `excerpt` or `featured_image` to the page by dragging it into the Page area. The title heading, hidden body label and pinned toolbar have no setting. [Open questions](#open-questions) covers a site-wide way back.

`excerpt` and `featured_image` already carry these meanings elsewhere in EmDash: SEO uses `excerpt` as the description fallback, and the editor gives `featured_image` its featured image card.

**Field order.** Field order still sets the default page order, the schema API's field order and the order in exported seeds. Only the editor's arrangement moves to the layout.

**Templates.** The blog, starter and portfolio template seeds (and their `-cloudflare` variants) declare layouts that match their entries' own pages:

| Template  | `header`                                                                                   | `panel`                                 |
| --------- | ------------------------------------------------------------------------------------------ | --------------------------------------- |
| Blog      | `terms:tag`, `title`, `excerpt`, `bylines`, `publishedAt`, `readingTime`, `featured_image` | None                                    |
| Starter   | `featured_image`, `title`, `publishedAt`, `terms:category`                                 | `excerpt`, which only the listings show |
| Portfolio | `title`, `summary`, `client`, `year`, `terms:tag`, `url`, `featured_image`                 | `featured`                              |

Because seeds apply at setup, a site already created from a template keeps the default layout until an admin or agent sets one.

**Personal sidebar layouts.** Stored layouts stay valid and are not rewritten. The amended rules apply to layout sections and to sections the editor reveals.

**Older versions.** An older server ignores `editorLayout` on update and returns 200, and rejects any transfer package whose collection record includes `editorLayout`. A seed that declares `editorLayout` requires a version that supports it.

**Changesets.** Minor versions of `emdash` and `@emdash-cms/admin`. The changeset lists the visible upgrade changes and explains how to move a field back to the page.

**Other proposals.** This design pull request amends [Customizable admin sidebars](customizable-admin-sidebars.md) and [Editorial comments](editorial-comments.md), as detailed in [Personal sidebar layout](#personal-sidebar-layout) and [Other editor features](#other-editor-features).

## Security and privacy

Writing `editorLayout` requires `schema:manage`, which only Admins hold. The setting holds field slugs from the same collection, header parts, and group IDs and labels, all validated on write. Each group label is plain text of at most 100 characters and renders as text. Because no list can repeat an item and no group can be empty, the setting's size is bounded by the number of fields and taxonomies.

The layout controls presentation only and never decides whether a role can read or write a field. A field in the settings panel is just as readable and writable through the content API as a field on the page.

The manifest already sends each collection's field definitions to every signed-in user of the admin. The resolved layout adds those field slugs and group labels, with no content.

No additional security or privacy surface.

## Performance

No public route reads the layout or gains a query. The registry's collection reads return one more column.

The manifest resolves each collection's layout in memory from the collections, fields and taxonomies it already loads. It adds no query.

In the editor, the header and the Taxonomies section share one state for each taxonomy, so showing terms in both places costs one admin request per taxonomy. The state outlives the settings panel, so closing or reopening the panel fetches nothing again. Typing in the title or body doesn't re-render the menus.

## Failure handling

- **Invalid stored layout.** The resolver ignores references and shapes that fail its checks. A column value that isn't a JSON object counts as no setting.
- **Rejected write.** The stored setting is unchanged. Content Types shows the server's message and keeps the previous layout.
- **Field deleted without pruning.** The resolver ignores the stale name and drops any group left empty. The stale name stays in the stored setting until a write replaces that key, and `export-seed` omits it.
- **Migration retry.** The migration checks for the column before adding it, so it can run again after a lost response on D1.
- **Failed term save.** The chips go back to the terms the entry has. An error toast names the terms that weren't added or removed, or the taxonomy when the change did both. It shows the server's message, or "Check your connection." when the server couldn't be reached. **Try again** makes the change again and gives the focus back to where it was.
- **Failed term create.** The chip with the spinner goes away. The open menu names the term and shows the server's message or "Check your connection.", and puts the name back in the search field unless the writer is typing another one. Once the menu is closed, a toast shows the same.
- **Failed byline create.** The form stays open with its values and shows the error.
- **Failed date change.** The dialog stays open with its values and shows the error, and the focus returns to the button that was pressed.
- **Blocked save.** The editor reveals the first invalid field, including one in a closed panel, a closed sheet or a hidden section.

## Verification

- **Resolver unit tests.** Cover each shipped collection shape in a table: blog, starter and portfolio collections (with the headers their seeds declare), default-seed Posts and Pages, marketing-template Pages, fixtures with a body named `body`, a post with only one of `excerpt` and `featured_image`, fields with those names and other types, and a collection with no title or body. Add rows for a header without the title, `terms` with `terms:tag`, `terms:<taxonomy>` for a taxonomy the collection doesn't have, `readingTime` without a body, a default header field listed in `panel`, a group holding the body, an empty group, a repeated group ID, a stale name, a wrong type, a field no list places, an unplaced body, an unknown key, and an item shape from a later version. Each reason in `notShown` has a row, and a default header never reports one.
- **Core tests on SQLite and PostgreSQL.** A layout round-trips through the update and get endpoints. Each key merges, `null` resets a key, and `editorLayout: null` clears the setting. A write sending one key succeeds even while another stored key holds a stale name. Moving a field between places in one write succeeds, while sending only one of the two keys fails with the two-places error. Each error in the table returns its message. Deleting a field, changing its type and setting `titleField` prune the setting, and deleting a group's last field removes the group. `listColumns` and `quickCreate` survive a layout write, and the layout survives an `admin` write.
- **Seed tests.** A seed with a layout validates, applies after its fields, and round-trips through `export-seed` (which omits stale names). A seed naming an undeclared field fails validation, while one naming `terms:tag` before its taxonomy exists passes. A seed that declares `tag` and names `terms:tags` passes with a warning. The blog, starter and portfolio seeds declare the headers their pages show.
- **MCP and CLI tests.** `schema_update_collection` and `emdash schema update` set a layout, the read-back matches, and a failed write returns the full message. A header part that doesn't show is named with its reason in the write's response and in a later read, and assigning the missing taxonomy makes it show.
- **Admin component tests.** Header items render in the listed order. The title, header text and header image render without visible labels while keeping their accessible names. Consecutive property rows form one block, a terms part next to them becomes a labelled row, and consecutive bylines, date and reading time share one line. Pressing Enter in the title focuses the next header field or the body. Empty header fields and parts show their prompts, and adding the first value doesn't change the line's height. Chosen options stay in the menu, a term chosen in the header shows in the Taxonomies section, and a term chosen before the first save is in the create request. Delete on a chip removes it and moves focus to its neighbour. A read-only user sees no controls. Groups render with headings on the page and as their own sections in the panel. Details is absent when the panel has no ungrouped fields.
- **Content Types tests.** Dragging a field between areas sends one update with both keys. Adding and removing header parts works for each kind. A part in `notShown` shows its reason, and stays in the setting when another row moves in or out of the header. Creating and renaming a group work, removing a group keeps its fields in the area, a group with an Arabic label gets `group_1`, and renaming keeps the ID. Field order is unchanged after any arrangement.
- **Panel tab tests.** A tab shows only when its section does, and one tab shows no strip. The arrow keys move between tabs. Revisions doesn't fetch until its tab opens, and a visited tab keeps its state. A plugin panel shows on Details. Tabs follow a saved personal order, and hiding a section removes its tab.
- **Personal layout tests.** A saved order without the layout sections shows them after Publish without changing the position of any other section. A hidden layout section shows in a collection where it holds a required field and stays hidden where it doesn't. A hidden Bylines section shows when the byline menu's **Roles and profiles** button reveals it.
- **Browser tests.** Publishing with an empty required panel field while the panel is closed opens the panel (or the sheet at phone width) and focuses the field. Publishing with an over-long value in a hidden group section shows that section. A `?field=` link to a panel field opens the panel, and one to `seo` selects the SEO tab. The pinned toolbar formats a body selection after focus has been in the title, and takes one Tab stop. Comments and presence markers work on property rows and panel fields.
- **Visual regression.** New baselines for the editor with a saved entry, a new entry and a closed panel, in light mode, dark mode and Arabic, for the blog and portfolio layouts.
- **Manual check.** An upgraded site with a saved personal sidebar layout and no `editorLayout` shows every field.

## Rollout and implementation

Implementation splits into pull requests that each work without the ones after them. The first two merge before the next release is cut, because admins use Content Types to move a default header field back to the page.

1. **Layouts.** The model and API: the migration, the resolver, validation, the update and get endpoints, the manifest, MCP, the CLI command, seeds, export, transfer, the skills and the reference docs. The editor: the field frame, the reveal operation, the header, the page, the panel sections, validation order, the revision view, and the personal sidebar rules. The blog, starter and portfolio seeds declare their headers.
2. **Content Types.** The three areas, header parts, groups, dragging and the Show in menu.
3. **Settings panel tabs.** The Details, Outline, SEO and Revisions tabs, in the admin alone.
4. **Pickers.** The menu that the header's terms and bylines use, and the settings panel's term and byline pickers in the same style.
5. **Terms in the header.** Terms chosen, created and removed in the header, on a new entry too. Until it merges, the header links the terms to the Taxonomies section and hides an empty line.
6. **Bylines and date in the header.** Both edited in the header, and the keyboard moving between the header and the body. Until it merges, the header links them to their settings panel controls and hides the empty ones.

A behavior-preserving refactor that extracts the field frame from `ContentEditor.tsx` can merge before this RFC is accepted.

There is no feature flag. The editor layout applies to every collection once the first pull request is released.

## Alternatives

- **A `placement` key in each field's `options`.** The prototype used this approach. Field updates replace `options` as a whole, so any script that updates a field's options removes its placement. Blocks fields reject unknown options, the manifest replaces a select field's `options` with its choices, and plugin widgets share the same object for their own options. Ordering or grouping across fields would also need a tie-breaker.
- **A key in the collection's `admin` settings.** An `admin` update replaces the whole object, and `parseCollectionAdmin` drops unknown keys, so an unrelated write can remove a layout stored there.
- **Named roles, such as a summary and a cover.** An earlier draft of this RFC gave the header two roles. The role names didn't match the fields' own labels, and roles couldn't follow a template's header order or hold the portfolio's client, year and website.
- **Header parts that only link to the settings panel.** This needs less code, but it sends a writer to the panel for something the page shows, and an entry with no terms or bylines has nothing in the header to select.
- **Title, summary and body as one document.** The New York Times' Oak editor stores its headline, byline and summary inside the story. Storing EmDash's title and excerpt inside the body would change stored content and the content API that themes, SEO, search and the content list read. Joining those fields into one document only while editing would keep the existing storage format. Doing so would require reworking co-editing, field widgets, per-field validation, `?field=` links and comments to gain one undo history and selection across the title and body. Because this layout describes where fields show rather than how the editor is built, it doesn't rule that out later.
- **Reading the header from the template.** The admin can't read a theme's code at runtime. Reading a rendered page needs a published entry with a URL, and fails for drafts, new entries and collections without routes.
- **Copying the theme's columns.** The middle column shares the screen with the settings panel and the comments margin, and a theme's columns stack on a phone anyway.
- **Layout presets per collection.** Presets such as Article and Page can't mark a product's SKU as metadata or follow a template's order.
- **A separate layout resource per content type.** Contentful takes this approach, but a resource outside the schema drifts when fields change and needs its own endpoints and seed format.
- **Opt-in per collection.** Existing sites would keep the form until someone changed a setting, and the admin would carry two editors with no end date.
- **Placement per user.** Team members would see different forms for the same entry. None of the products reviewed offers it.

## Drawbacks

- Every site sees a different editor after upgrading, on a minor release.
- The default header for posts follows the blog template. A site whose template orders its header differently sees the blog order until an admin or agent sets `header`.
- The default tells posts from pages by the field names `excerpt` and `featured_image`. A collection of posts that uses other names gets the shorter header until an admin or agent sets `header`.
- Nothing checks that `header` matches the template. A template change has to update `header` in the same change.
- Once Content Types or an agent sets `header`, it stops following the default. Any taxonomy assigned to the collection later won't appear in the header until someone adds it.
- The title always shows in the header, even for templates that show it only in the page's `<title>`, such as the marketing template.
- A collection has two related properties: `editorLayout` and `resolvedEditorLayout`. Writing `resolvedEditorLayout` fails with a message that names `editorLayout`.
- Once a layout is set, the editor's display order and the collection's field order can differ.
- Each area is saved whole. When two people arrange the same area of a collection at once, the later save replaces the earlier one, as with menu and taxonomy order.
- `titleField` is documented as the content list's Title column, and it also decides the editor's heading (as the editor already does today).
- Below 1680px, a panel field and its comment thread can't be seen at the same time.
- Terms save at once, while the title and body of a live entry wait for **Publish changes**. A writer who edits them side by side in the header can publish a term before the text it belongs with.
- With tabs, the outline and the entry's settings can't be seen at the same time.

## Open questions

- **Should a site have a way back to the form?** This RFC proposes none. If Maintainers want one, a single site-wide setting kept for a fixed number of releases costs less than a setting per collection.
- **Should header parts be allowed after the body,** for templates such as the starter template that show tags at the end?
