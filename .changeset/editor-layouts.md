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

#### Setting a layout

`editorLayout` lists fields in `header`, `page` and `panel` (the settings panel). The header also accepts `terms`, `terms:<taxonomy>`, `bylines`, `publishedAt` and `readingTime`, and the page and panel accept named groups. `body` names the main Portable Text field when it isn't `content` or `body`.

```json
{
	"header": ["title", "summary", "client", "year", "terms:tag", "url", "featured_image"],
	"panel": ["featured", { "id": "inventory", "label": "Inventory", "fields": ["sku", "stock"] }]
}
```

Set it in a seed file, with `PUT /_emdash/api/schema/collections/{slug}`, with the MCP tool `schema_update_collection`, or with the new `emdash schema update` command. The response's `resolvedEditorLayout` shows where every field ends up, and its `notShown` explains any header part that doesn't show, such as `terms:tags` on a site whose taxonomy is named `tag`.

To put `excerpt` and `featured_image` back on the page, list them in `page` with the body, in the order you want:

```sh
emdash schema update posts --editor-layout '{"page":["excerpt","content","featured_image"]}'
```

`--editor-layout null` returns a collection to the default layout. See [Editor layout](https://docs.emdashcms.com/themes/seed-files/#editor-layout) for every rule.
