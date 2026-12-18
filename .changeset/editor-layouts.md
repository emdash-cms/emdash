---
"emdash": minor
"@emdash-cms/admin": minor
---

Adds editor layouts. The content editor now arranges each collection's fields into a header, the page and the settings panel, and a new `editorLayout` collection setting decides where each field shows.

#### What changes after upgrading

Collections without an `editorLayout` setting use the default layout:

- The title field renders as a large heading with no box or label, and the body's formatting toolbar stays pinned to the top of the page as you scroll.
- A `text` field named `excerpt` renders under the title as lead text, and an `image` field named `featured_image` renders at the column's width below the byline line.
- The entry's terms, bylines, publication date and reading time show in the header when the entry has them. The terms, bylines and date link to their controls in the settings panel.
- The body's word count, character count and reading time move from below the body to the top of the settings panel's Outline section.
- In a collection without a Portable Text `content` field, a Portable Text field named `body` becomes the body, with the outline, word count and document styling.

Every field stays visible and editable, and keeps its ID, accessible name and `?field=` link. When a save or publish is blocked, the editor opens the settings panel or section that holds the first invalid field and focuses it.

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

`editorLayout` has four optional keys: `header`, `page` and `panel` lists of field slugs, and `body`. The header also accepts the parts `terms`, `terms:<taxonomy>`, `bylines`, `publishedAt` and `readingTime`, and the page and panel accept groups:

```json
{
	"header": ["title", "summary", "client", "year", "terms:tag", "url", "featured_image"],
	"panel": ["featured", { "id": "inventory", "label": "Inventory", "fields": ["sku", "stock"] }]
}
```

Set it with `PUT /_emdash/api/schema/collections/{slug}`, the MCP tool `schema_update_collection`, the new `emdash schema update <collection> --editor-layout <json>` command, or a collection's `editorLayout` in a seed file. Each key you send replaces that key, and `null` returns it to its default. Collection responses include the read-only `resolvedEditorLayout`, which shows where every field ends up.

Scripts can move `excerpt` and `featured_image` back to the page by listing them in `page` with the body, in the order you want:

```sh
emdash schema update posts --editor-layout '{"page":["excerpt","content","featured_image"]}'
```
