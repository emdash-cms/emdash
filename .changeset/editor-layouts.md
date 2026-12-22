---
"emdash": minor
"@emdash-cms/admin": minor
---

Adds editor layouts, so the content editor shows an entry the way its page does. The title and what the page shows above the body form a header, the body follows, and the settings panel can hold the fields that readers never see. A new `editorLayout` collection setting decides where each field shows.

#### What changes after upgrading

Collections without an `editorLayout` setting use a default layout:

- The title is a large heading with no box or label, and the body's formatting toolbar stays pinned to the top of the page as you scroll.
- In a collection with a `text` field named `excerpt` or an `image` field named `featured_image`, such as posts, those fields move into the header, along with the entry's terms, bylines, publication date and reading time. The terms, bylines and date link to their controls in the settings panel.
- In other collections, such as pages, the header shows only the title and the entry's terms.
- The body's word count, character count and reading time move from below the body to the settings panel's **Outline** section.
- A Portable Text field named `body` becomes the body when the collection has no Portable Text field named `content`. It gains the outline, the word count and document styling.

Every field stays visible and editable, and keeps its ID, accessible name and `?field=` link. When an invalid field blocks a save, the editor opens the settings panel if the field is there, focuses it and highlights it for a moment.

In Content Types, a collection's field list now shows the editor layout, with each field in the Header, Page or Settings panel area. Dragging a field there moves it in the editor and no longer changes the field order. Field order still sets the default page order and the order the schema API returns, and the field reorder endpoint keeps working.

#### Arranging a layout in Content Types

Open a collection in Content Types and arrange its fields:

- Drag a field within an area, into another area, or in and out of a group. With the keyboard, press Space or Enter on a field's handle, move it with the Up and Down arrow keys, and press Space or Enter again to drop it.
- Use a field's menu to show it in the Header, Page or Settings panel, or to put it in a group.
- Use **Add to header** to show the entry's taxonomies, bylines, publication date or reading time in the header, and each part's menu to remove it.
- Use **Add group** to collect fields under a heading on the page or in the settings panel. A group's menu renames or removes it, and removing a group keeps its fields.

The title always stays in the header and the body on the page. Each change saves right away, and a new group is saved once it holds a field. If the server rejects a change, the field list shows its message and keeps the previous layout.

To show `excerpt` and `featured_image` on the page again, drag them into the Page area.

#### Setting a layout from code

`editorLayout` lists fields in `header`, `page` and `panel` (the settings panel). The header also accepts `terms`, `terms:<taxonomy>`, `bylines`, `publishedAt` and `readingTime`, and the page and panel accept named groups. `body` names the main Portable Text field when it isn't `content` or `body`.

```json
{
	"header": ["title", "summary", "client", "year", "terms:tag", "url", "featured_image"],
	"panel": ["featured", { "id": "inventory", "label": "Inventory", "fields": ["sku", "stock"] }]
}
```

Set it in a seed file, with `PUT /_emdash/api/schema/collections/{slug}`, with the MCP tool `schema_update_collection`, or with the new `emdash schema update` command. The response's `resolvedEditorLayout` shows where every field ends up, and its `notShown` explains any header part that doesn't show, such as `terms:tags` on a site whose taxonomy is named `tag`. Content Types gives the same reason on that part's row.

Scripts can move `excerpt` and `featured_image` back to the page by listing them in `page` with the body, in the order you want:

```sh
emdash schema update posts --editor-layout '{"page":["excerpt","content","featured_image"]}'
```

`--editor-layout null` returns a collection to the default layout. See [Editor layout](https://docs.emdashcms.com/themes/seed-files/#editor-layout) for every rule.
