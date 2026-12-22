# Schema and Seed Files

The seed file (`seed/seed.json`) defines the site's entire schema and optional demo content. It's inlined into the build; its schema is applied automatically and its demo content only on request (see [Applying Seeds](#applying-seeds)).

## Seed File Structure

```json
{
	"$schema": "https://emdashcms.com/seed.schema.json",
	"version": "1",
	"meta": {
		"name": "My Site",
		"description": "A description of this site",
		"author": "Author Name"
	},
	"settings": { ... },
	"blockTypes": [ ... ],
	"collections": [ ... ],
	"taxonomies": [ ... ],
	"menus": [ ... ],
	"widgetAreas": [ ... ],
	"sections": [ ... ],
	"bylines": [ ... ],
	"content": { ... }
}
```

## Collections

Collections define content types. Each collection becomes a database table (`ec_{slug}`).

```json
{
	"slug": "posts",
	"label": "Posts",
	"labelSingular": "Post",
	"supports": ["drafts", "revisions", "search", "seo"],
	"commentsEnabled": true,
	"fields": [ ... ]
}
```

### Collection Supports

| Support         | Description                                                                           |
| --------------- | ------------------------------------------------------------------------------------- |
| `drafts`        | Draft/published workflow                                                              |
| `revisions`     | Revision history                                                                      |
| `preview`       | Signed draft previews                                                                 |
| `no-scheduling` | Disables creating or changing publication schedules; scheduling is enabled by default |
| `scheduling`    | Deprecated no-op, accepted for compatibility                                          |
| `search`        | Full-text search indexing                                                             |
| `seo`           | SEO meta fields in admin                                                              |

### Editor Layout

`editorLayout` arranges a collection's content editor to match the page that renders one entry. Every field shows in one place: the **header** (the title and what the page shows above the body), the **page** (the body and the rest of the content), or the **settings panel** (what the page doesn't show).

Read the template that renders one entry, such as `src/pages/posts/[slug].astro`, and write the layout from it:

1. **`header`**: list what the template shows above the body, top to bottom. Use a field's slug for a field, and these parts for the rest:

   | The template shows                     | Part          | Needs                                                                  |
   | -------------------------------------- | ------------- | ---------------------------------------------------------------------- |
   | One taxonomy, such as `data.terms.tag` | `terms:tag`   | The taxonomy's exact `name`, with this collection in its `collections` |
   | Every taxonomy the collection has      | `terms`       | At least one taxonomy with this collection in its `collections`        |
   | `data.bylines`                         | `bylines`     |                                                                        |
   | `data.publishedAt`                     | `publishedAt` |                                                                        |
   | A reading time computed from the body  | `readingTime` | A body                                                                 |

2. **`body`**: the main Portable Text field. Leave the key out when that field is named `content` or `body`. Otherwise set it to the field's slug.
3. **`page`**: leave the key out when the remaining fields already follow the page's order. Fields that no list places show on the page in field order.
4. **`panel`**: list what the template doesn't show, such as flags, IDs, internal notes, and fields used only in listings or metadata. Put related fields in a group: `{ "id": "inventory", "label": "Inventory", "fields": ["sku", "stock"] }`.

When you change the template, update the layout in the same change.

**Article.** The template shows a hero image, categories, title, standfirst, bylines and date, then the body, then tags. `excerpt` appears only in listings and the meta description.

```json
"editorLayout": {
	"header": ["featured_image", "terms:category", "title", "subtitle", "bylines", "publishedAt"],
	"panel": ["excerpt"]
}
```

The tags come after the body, so they stay out of `header`. Editors assign them in the settings panel, which always holds the entry's terms, bylines, and publication date.

**Landing page.** The template shows a stack of blocks from `sections` and uses `title` only in the browser tab. `campaign_code` is internal.

```json
"editorLayout": {
	"panel": ["campaign_code"]
}
```

The title always shows in the header, even when the page doesn't show it. Without an `excerpt` or `featured_image` field, the default header adds only the entry's terms. When the collection has a taxonomy that the page doesn't show, set `"header": ["title"]` too.

**Product or project.** The template shows a photo, name and price, then a rich text `description`, then a `specs` repeater. `sku` and `stock` are internal.

```json
"editorLayout": {
	"header": ["photo", "title", "price"],
	"body": "description",
	"panel": [{ "id": "inventory", "label": "Inventory", "fields": ["sku", "stock"] }]
}
```

These rules apply to every layout:

- Every key is optional. Without `header`, a collection with a `text` field named `excerpt` or an `image` field named `featured_image` gets `terms`, the title, `excerpt`, `bylines`, `publishedAt`, `readingTime` and `featured_image`. Any other collection gets `terms` and the title.
- Listing a field in `page` or `panel` takes it out of the default header, so `{ "page": ["content", "excerpt"] }` is enough to move `excerpt` below the body. When `header` is set, change both keys to move a field.
- Editors change terms, bylines and the date in the header itself, and an empty part shows a prompt such as "Add tag". List only the parts the page shows.
- A field can't be in two places. The header and panel don't accept `portableText`, `blocks` or `repeater` fields. Only `header` accepts header parts.

Check the layout before you report it done:

- **In a seed**, run `npx emdash seed seed/seed.json --validate`. It rejects a layout that names an undeclared field, and warns about a header part that won't show.
- **On a running site**, set the layout with `schema_update_collection` (MCP) or `npx emdash schema update <collection> --editor-layout '<json>'`, then read `resolvedEditorLayout` in the response. It lists where every field shows. `notShown` lists each header part that doesn't show, with the reason: `terms:tags` when the taxonomy is named `tag`, a taxonomy that isn't assigned to the collection, or `readingTime` without a body. To assign a taxonomy to the collection, add the collection to the taxonomy's `collections` in the seed. On a running site, send the full list with `taxonomy_update` (MCP) or `PUT /_emdash/api/taxonomies/<name>`. A site on an older version returns no `resolvedEditorLayout` and ignores the setting.
- To undo a layout, set `editorLayout` to `null`. The collection returns to the default layout.

### Slug Rules

- Lowercase alphanumeric + underscores: `/^[a-z][a-z0-9_]*$/`
- Max 63 characters
- Cannot conflict with reserved slugs

## Field Types

| Type           | Column type | Runtime shape                         | Notes                        |
| -------------- | ----------- | ------------------------------------- | ---------------------------- |
| `string`       | TEXT        | `string`                              | Single line text             |
| `text`         | TEXT        | `string`                              | Multi-line text (textarea)   |
| `url`          | TEXT        | `string`                              | URL input                    |
| `number`       | REAL        | `number`                              | Floating point               |
| `integer`      | INTEGER     | `number`                              | Whole numbers                |
| `boolean`      | INTEGER     | `boolean`                             | Stored as 0/1                |
| `datetime`     | TEXT        | `string` (ISO 8601)                   | Not converted to `Date`      |
| `select`       | TEXT        | `string`                              | One configured option        |
| `multiSelect`  | JSON        | `string[]`                            | Configured option list       |
| `image`        | TEXT        | `{ id, src?, alt?, width?, height? }` | **Object, not a string**     |
| `reference`    | none        | Links under `references`              | No column; see below         |
| `file`         | TEXT        | `{ id, url?, filename?, ... }`        | File reference               |
| `slug`         | TEXT        | `string`                              | Slug input                   |
| `repeater`     | JSON        | `object[]`                            | Repeated structured rows     |
| `portableText` | JSON        | `PortableTextBlock[]`                 | Rich text as structured JSON |
| `blocks`       | JSON        | `{ _type, _version, _key, ... }[]`    | Ordered typed composition    |
| `json`         | JSON        | `unknown`                             | Arbitrary JSON data          |

### Field Definition

```json
{
	"slug": "title",
	"label": "Title",
	"type": "string",
	"required": true,
	"searchable": true
}
```

Fields can have:

- `slug` (required) -- field identifier; cannot use a system field name such as `published_at`. See the [reserved field slugs](https://docs.emdashcms.com/reference/field-types/#reserved-field-slugs) for the full list.
- `label` (required) -- display label in admin
- `type` (required) -- one of the types above
- `required` -- validation
- `searchable` -- include in full-text search index

### Common Field Patterns

**Blog post:**

```json
"fields": [
	{ "slug": "title", "label": "Title", "type": "string", "required": true, "searchable": true },
	{ "slug": "featured_image", "label": "Featured Image", "type": "image" },
	{ "slug": "content", "label": "Content", "type": "portableText", "searchable": true },
	{ "slug": "excerpt", "label": "Excerpt", "type": "text" }
]
```

**Portfolio project:**

```json
"fields": [
	{ "slug": "title", "label": "Title", "type": "string", "required": true, "searchable": true },
	{ "slug": "featured_image", "label": "Featured Image", "type": "image", "required": true },
	{ "slug": "client", "label": "Client", "type": "string" },
	{ "slug": "year", "label": "Year", "type": "string" },
	{ "slug": "summary", "label": "Summary", "type": "text", "searchable": true },
	{ "slug": "content", "label": "Content", "type": "portableText", "searchable": true },
	{ "slug": "gallery", "label": "Gallery", "type": "repeater", "validation": { "subFields": [{ "slug": "image", "label": "Image", "type": "image", "required": true }] } },
	{ "slug": "url", "label": "Project URL", "type": "url" }
]
```

**Page (minimal):**

```json
"fields": [
	{ "slug": "title", "label": "Title", "type": "string", "required": true, "searchable": true },
	{ "slug": "content", "label": "Content", "type": "portableText", "searchable": true }
]
```

## Block types

Define `blockTypes` before collections that use a `blocks` field. Each type retains every numbered version and names one active version for new blocks.

```json
{
	"version": "1",
	"blockTypes": [
		{
			"slug": "hero",
			"label": "Hero",
			"currentVersion": 1,
			"versions": [
				{
					"version": 1,
					"fields": [
						{ "slug": "heading", "label": "Heading", "type": "string", "required": true },
						{ "slug": "image", "label": "Image", "type": "image" }
					]
				}
			]
		}
	],
	"collections": [
		{
			"slug": "pages",
			"label": "Pages",
			"fields": [
				{
					"slug": "layout",
					"label": "Layout",
					"type": "blocks",
					"validation": { "allowedTypes": ["hero"], "maxItems": 20 }
				}
			]
		}
	]
}
```

Compatible changes amend the active version. A breaking change creates a new inactive version; deploy renderers for it before activation, then migrate stored blocks explicitly. Removing a type from `allowedTypes` moves it to the server-managed `retiredTypes` list.

Seeded block values include their type version and stable key:

```json
{
	"_type": "hero",
	"_version": 1,
	"_key": "home-hero",
	"heading": "Build something useful"
}
```

Adding a required blocks field or a positive `minItems` rule to a populated collection is not an additive schema change. Backfill every existing entry before enforcing the requirement.

Block fields support scalar, text, selection, Portable Text, image, file, and repeater fields. References, JSON, slugs, nested blocks, custom widgets, indexes, uniqueness, and per-subfield localization are not supported inside block definitions.

## Taxonomies

Taxonomies are tag/category systems attached to collections.

```json
{
	"name": "category",
	"label": "Categories",
	"labelSingular": "Category",
	"hierarchical": true,
	"collections": ["posts"],
	"terms": [
		{ "slug": "development", "label": "Development" },
		{ "slug": "design", "label": "Design" }
	]
}
```

- `hierarchical: true` -- tree structure (like WordPress categories)
- `hierarchical: false` -- flat list (like WordPress tags)
- `collections` -- which collections this taxonomy applies to
- `terms` -- sample terms, applied together with sample content

## Menus

Navigation menus, managed from the admin UI.

```json
{
	"name": "primary",
	"label": "Primary Navigation",
	"items": [
		{ "type": "custom", "label": "Home", "url": "/" },
		{ "type": "custom", "label": "About", "url": "/pages/about" },
		{ "type": "custom", "label": "Posts", "url": "/posts" }
	]
}
```

Menu item types:

- `custom` -- arbitrary URL
- Content references are resolved at render time

## Widget Areas

Named regions where editors can add configurable widgets.

```json
{
	"name": "sidebar",
	"label": "Sidebar",
	"description": "Widget area displayed on single post pages",
	"widgets": [
		{
			"type": "component",
			"componentId": "core:search",
			"title": "Search"
		},
		{
			"type": "component",
			"componentId": "core:categories",
			"title": "Categories"
		},
		{
			"type": "component",
			"componentId": "core:tags",
			"title": "Tags"
		},
		{
			"type": "component",
			"componentId": "core:recent-posts",
			"title": "Recent Posts",
			"props": { "count": 5, "showDate": true }
		},
		{
			"type": "component",
			"componentId": "core:archives",
			"title": "Archives",
			"props": { "type": "monthly", "limit": 6 }
		},
		{
			"type": "content",
			"title": "About",
			"content": [
				{
					"_type": "block",
					"style": "normal",
					"children": [{ "_type": "span", "text": "Some rich text content." }]
				}
			]
		}
	]
}
```

### Widget types

| Type        | Description               | Key fields             |
| ----------- | ------------------------- | ---------------------- |
| `content`   | Rich text (Portable Text) | `content`              |
| `menu`      | Navigation menu           | `menuName`             |
| `component` | Core or custom component  | `componentId`, `props` |

### Core widget components

- `core:search` -- search form
- `core:categories` -- category list with counts
- `core:tags` -- tag cloud
- `core:recent-posts` -- latest posts list
- `core:archives` -- monthly archive links

## Sections (Reusable Blocks)

Reusable content blocks that editors can insert via `/section` slash command in the editor.

```json
{
	"slug": "newsletter-signup",
	"title": "Newsletter Signup",
	"description": "A call-to-action block for newsletter subscriptions",
	"keywords": ["newsletter", "subscribe", "email", "cta"],
	"source": "theme",
	"content": [
		{
			"_type": "block",
			"style": "h3",
			"children": [{ "_type": "span", "text": "Stay in the loop" }]
		},
		{
			"_type": "block",
			"style": "normal",
			"children": [{ "_type": "span", "text": "Get notified when new posts are published." }]
		}
	]
}
```

## Bylines

Named author profiles, independent of user accounts.

```json
{
	"id": "byline-editorial",
	"slug": "emdash-editorial",
	"displayName": "EmDash Editorial"
}
```

Guest bylines:

```json
{
	"id": "byline-guest",
	"slug": "guest-contributor",
	"displayName": "Guest Contributor",
	"isGuest": true
}
```

## Settings

Site-wide settings:

```json
"settings": {
	"title": "My Blog",
	"tagline": "Thoughts on building for the web"
}
```

Available keys: `title`, `tagline`, `logo`, `favicon`, `url`, `postsPerPage`, `dateFormat`, `timezone`, `social`, `seo`.

## Content

Sample content organized by collection slug:

```json
"content": {
	"posts": [
		{
			"id": "post-1",
			"slug": "hello-world",
			"status": "published",
			"data": {
				"title": "Hello World",
				"excerpt": "My first post.",
				"featured_image": {
					"$media": {
						"url": "https://images.unsplash.com/photo-xxx?w=1200&h=800&fit=crop",
						"alt": "Description of image",
						"filename": "hello-world.jpg"
					}
				},
				"content": [
					{
						"_type": "block",
						"style": "normal",
						"children": [{ "_type": "span", "text": "This is the body text." }]
					}
				]
			},
			"bylines": [
				{ "byline": "byline-editorial" }
			],
			"taxonomies": {
				"category": ["development"],
				"tag": ["webdev", "opinion"]
			}
		}
	],
	"pages": [
		{
			"id": "about",
			"slug": "about",
			"status": "published",
			"data": {
				"title": "About",
				"content": [
					{
						"_type": "block",
						"style": "normal",
						"children": [{ "_type": "span", "text": "About this site." }]
					}
				]
			}
		}
	]
}
```

### Media references in seed content

Use `$media` for image fields -- EmDash downloads and stores the image:

```json
"featured_image": {
	"$media": {
		"url": "https://images.unsplash.com/photo-xxx?w=1200&h=800&fit=crop",
		"alt": "Description",
		"filename": "my-image.jpg"
	}
}
```

### Reference fields in seed content

Declare the field with the collection it links to:

```json
{
	"slug": "author",
	"label": "Author",
	"type": "reference",
	"validation": { "targetCollection": "authors", "multiple": false }
}
```

Such a field stores no column. Its links live in `_emdash_content_references`, keyed by each entry's
translation group, and content reads return the linked entries under `references`.

In content, use `$ref:id` with the `id` of an entry in the target collection (here an entry in
`content.authors`). That collection's entries must come before this one in `content`:

```json
"author": "$ref:author-jane"
```

A reference field declared without `targetCollection` keeps a TEXT column instead and holds the
resolved entry ID as a plain string, which is how reference fields behaved before EmDash modelled
relations.

### Portable Text in seed content

Content fields of type `portableText` are arrays of blocks:

```json
[
	{
		"_type": "block",
		"style": "normal",
		"children": [{ "_type": "span", "text": "A paragraph." }]
	},
	{
		"_type": "block",
		"style": "h2",
		"children": [{ "_type": "span", "text": "A heading" }]
	},
	{
		"_type": "block",
		"style": "blockquote",
		"children": [{ "_type": "span", "text": "A quote." }]
	}
]
```

Inline marks (bold, italic, links):

```json
{
	"_type": "block",
	"style": "normal",
	"children": [
		{ "_type": "span", "text": "This is " },
		{ "_type": "span", "text": "bold", "marks": ["strong"] },
		{ "_type": "span", "text": " and " },
		{ "_type": "span", "text": "italic", "marks": ["em"] }
	]
}
```

Block styles: `normal`, `h1`-`h6`, `blockquote`.

### Draft content

Set `"status": "draft"` to create unpublished content:

```json
{
	"id": "post-draft",
	"slug": "work-in-progress",
	"status": "draft",
	"data": { ... }
}
```

## Applying Seeds

The seed at `.emdash/seed.json`, `package.json#emdash.seed`, or `seed/seed.json` is inlined into the build. On the first request before the setup wizard is completed, the runtime applies the seed's schema and structure once: collections, fields, taxonomy definitions, menus, redirects, widget areas, sections and settings. Later edits to the seed file are not re-applied to that database.

Sample content, bylines and taxonomy terms are applied only when you:

- choose sample content in the setup wizard,
- open `/_emdash/api/setup/dev-bypass` while running `astro dev` (add `?content=0` to skip content); the route returns 403 in any build, or
- run `npx emdash seed seed/seed.json` against a local SQLite database (`--database` defaults to `./data.db`).

Existing data is never overwritten.

Seed validation checks structure only: the version, required names and slugs, duplicates, taxonomy parents, and byline and menu references. It does not check field values, Portable Text, `$ref:` targets or `$media` URLs. An invalid seed is skipped on the first request without an error, so check it explicitly:

```bash
npx emdash seed seed/seed.json --validate
```

## Exporting Seeds

The command writes the seed to stdout:

```bash
npx emdash export-seed > seed/seed.json                            # Schema only
npx emdash export-seed --with-content=all > seed/seed.json         # Schema + all content
npx emdash export-seed --with-content=posts,pages > seed/seed.json # Specific collections
```
