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

#### Setting a layout

`editorLayout` has four optional keys: `header`, `page` and `panel` lists of field slugs, and `body`. The header also accepts the parts `terms`, `terms:<taxonomy>`, `bylines`, `publishedAt` and `readingTime`, and the page and panel accept groups:

```json
{
	"header": ["title", "summary", "client", "year", "terms:tag", "url", "featured_image"],
	"panel": ["featured", { "id": "inventory", "label": "Inventory", "fields": ["sku", "stock"] }]
}
```

Set it with `PUT /_emdash/api/schema/collections/{slug}`, the MCP tool `schema_update_collection`, the new `emdash schema update <collection> --editor-layout <json>` command, or a collection's `editorLayout` in a seed file. Each key you send replaces that key, and `null` returns it to its default. Collection responses include the read-only `resolvedEditorLayout`, which shows where every field ends up.

To show `excerpt` and `featured_image` on the page again, list them in `page` with the body, in the order you want:

```sh
emdash schema update posts --editor-layout '{"page":["excerpt","content","featured_image"]}'
```
