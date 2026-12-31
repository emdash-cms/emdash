---
title: Block styles for rich text content
type: rfc
status: proposed
authors:
  - Kevin Kyburz (@swissky)
champion: Kevin Kyburz (@swissky)
sponsor: Kevin Kyburz (@swissky)
discussions:
  - https://github.com/emdash-cms/emdash/discussions/144
  - https://github.com/emdash-cms/emdash/discussions/3871
created: 2026-11-30
---

# Block styles for rich text content

## Summary

Authors can apply named styles, such as "Narrow portrait" or "Lead paragraph", to individual blocks in rich text content. Plugins declare the styles and the CSS classes behind them. EmDash stores the classes on the Portable Text block as `cssClasses`, keeps them through every editor round trip, and renders them on the block's outer element. The site's stylesheet gives them their look.

## Problem and user case

Every block of a given type renders the same way. An author cannot mark one image, paragraph or separator for different presentation:

- a smartphone screenshot that should not fill the full content width on desktop,
- a lead paragraph or a drop cap,
- a bordered screenshot, an ornamental separator.

Today the only workaround is CSS that targets a block by its position in the rendered content, which breaks as soon as the content changes.

Plugins cannot close this gap. Rich text is converted by two implementations: the shared editor converter (`packages/admin/src/portable-text/convert.ts`, used by both the admin editor and `InlinePortableTextEditor`) and the core converters (`packages/core/src/content/converters/`). Each copies a fixed list of attributes per built-in block type. Measured on `main` at 83c764e41, and unchanged after the inline editor moved onto the admin converter: a `cssClasses` field on a paragraph, heading, image, code block or separator is dropped by a round trip through either converter. Only plugin blocks keep extra fields in the editor converter, because they store the block whole. An extra field set through the API, MCP, an import or a plugin is therefore lost the next time the entry is opened and saved in the editor.

Sites that move from WordPress lose information too. WordPress offers block styles (`register_block_style()`) and an "Additional CSS class(es)" field on every block, and the Gutenberg importer ignores `className` except for button variants.

Evidence of demand: Discussion #144 (six upvotes), Discussion #3871 with a migrated site that needs it, and the closed implementation in #143.

## Example

A site defines its styles in a local plugin:

```ts
definePlugin({
	id: "site-styles",
	admin: {
		blockStyles: [
			{ id: "narrow", label: "Narrow portrait", classes: "image-narrow", blocks: ["image"] },
			{ id: "bordered", label: "Bordered", classes: "image-bordered", blocks: ["image"] },
			{ id: "lead", label: "Lead paragraph", classes: "lead", blocks: ["paragraph"] },
		],
	},
});
```

The author selects an image, opens the block's style menu and checks "Narrow portrait". The stored block:

```json
{
	"_type": "image",
	"_key": "a1b2c3",
	"asset": { "_ref": "01J..." },
	"alt": "Settings screen on a phone",
	"cssClasses": "image-narrow"
}
```

The rendered output:

```html
<figure class="emdash-image image-narrow">...</figure>
```

The site's CSS:

```css
.image-narrow {
	max-inline-size: 360px;
	margin-inline: auto;
}
```

## Goals

- Authors apply and remove registered styles on a block from the editor, without typing class names.
- Classes on a block survive every round trip: editor load and save, revisions, drafts, duplication, copy and paste, inline (visual) editing, import and export.
- Built-in block components render the classes on their outer element.
- Plugin-contributed blocks receive the classes in their props.
- The WordPress importer carries Gutenberg `className` values over.
- Sandboxed plugins can declare styles, because the declaration is data.

## Non-goals

- Inline styles on text ranges (a `cssClass` mark). That needs separate decisions on mark nesting and overlap; it can follow in a later RFC on the same storage model.
- An inline `style` attribute or any other way to store CSS in content.
- Styles for content outside rich text fields (collection fields, menus, widgets).
- Shipping a default style set or default CSS in core.
- Editor preview of a style's visual effect.

## Detailed design

### Data model

- Any Portable Text block, at the top level of a rich text value or nested inside a container block, may carry `cssClasses?: string`: space-separated class names.
- The name matches the existing `cssClasses` field on menu items.
- Canonical form: tokens of 1 to 128 characters from `A-Z a-z 0-9 _ - : / . [ ] # %`, separated by single spaces, deduplicated, at most 32 tokens; further tokens are dropped. The character set covers utility-class frameworks (`md:max-w-sm`, `w-1/2`, `bg-[#fff]`, `w-[50%]`) and excludes quotes, `<`, `>`, `=`, `&` and whitespace inside a token. An empty result is stored by omitting the field, so unstyled content stays byte-for-byte unchanged.
- Lists are flat in Portable Text (one `block` per item). In the editor, `cssClasses` lives on the `bulletList` or `orderedList` node; on serialization, every direct item of that list receives the list's `cssClasses`, matching how `listId` is stored on numbered lists. When reading lists (in converters and `buildPortableTextListTree`), consecutive items at the same level with the same `listItem` type and normalized `cssClasses` belong to one list; a change in `cssClasses` starts a new list, and nested lists keep their own `cssClasses` independently. Storing the classes on every direct item keeps the list style intact when the first item is deleted or moved, and separates adjacent lists with different styles.
- Multi-paragraph quotes are also flat (consecutive blocks with `style: "blockquote"`). In the editor, `cssClasses` lives on the `blockquote` node; on serialization, every paragraph block in the quote receives the quote's `cssClasses`. When reading (in converters and `groupBlockquoteRuns`), consecutive blockquote blocks with the same normalized `cssClasses` group into one `<blockquote>`, and a change in `cssClasses` starts a new `<blockquote>`.
- One shared normalization function, exported from core, runs in every converter, on server writes and again at render time.

### Registration

- New optional `admin.blockStyles` array in `definePlugin()` and in the sandbox manifest, delivered to the admin through the existing manifest pipeline used by `portableTextBlocks`.
- Each entry: `id` (unique within the plugin), `label` (string shown in the menu), `classes` (normalized like stored values), optional `blocks` (block kinds the style applies to; all blocks when omitted), optional `group` (heading used to group entries in the menu).
- Block kinds are stable public names, independent of editor internals: the four text-block kinds (`paragraph`, `heading`, `blockquote`, `list`, since Portable Text stores all four under `_type: "block"`), any built-in Portable Text `_type` (`image`, `gallery`, `code`, `break`, `embed`, `video`, `table`, `htmlBlock`, `iframe`, `file`, `pullquote`, `columns`, `cover`, `buttons`, `button`, and future built-in types), plus the `_type` of a plugin-contributed block. Unknown kinds are skipped with a warning.
- Styles are declared by plugins only. A site that wants its own styles adds a local plugin, which keeps one registration path and works for sandboxed plugins.
- Invalid entries are skipped with a warning at manifest build time. Duplicate `id`s within a plugin keep the first.
- A style is "active" on a block when all of its classes are present.

### Editor

- A block style control appears for the selected block only when at least one registered style applies to that block type. With no registered styles the editor is unchanged.
- It lists applicable styles as checkboxes, grouped by `group`. Enabling a style adds its classes. Disabling a style removes its classes except any class still used by another active registered style on the same block. All other classes stay untouched.
- Classes on a block that no registered style covers (for example from an import) are listed as "Other classes" and can be removed individually. A free-text field for adding classes is out of scope for this RFC and can follow on the same storage.
- Pressing Enter to split a text block drops `cssClasses` on the new block (`keepOnSplit: false`), so typing after a styled paragraph or heading starts a plain block. Inside a `blockquote` or list, Enter splits the inner paragraph or list item while the outer quote or list keeps its classes.
- Pasting HTML from outside the editor ignores `class` attributes so styles from other sites do not leak into content. Copying and pasting blocks between EmDash editors preserves `cssClasses` through a `data-emdash-css-classes` attribute (normalized on paste), matching how `data-emdash-list-id` preserves list identity.
- All UI strings go through Lingui. Plugin labels are shown as provided. The control is keyboard operable, has an accessible name, and uses RTL-safe layout.
- Both the admin editor and the inline editor (`InlinePortableTextEditor`) use the same extension and control.

### Converters

- Both converters (the shared editor converter in `packages/admin/src/portable-text/convert.ts` and the core converter in `packages/core/src/content/converters/`) handle `cssClasses` once, for every node type, in both directions (ProseMirror attribute `cssClasses` and Portable Text field `cssClasses`), instead of per block type. Blocks added later get it without converter changes.
- Built-in block type guards with explicit field allowlists (`isBuiltInIframeBlock`, `isIframeBlock` in the core converter, `Iframe.astro`, and `isVideoBlock`) accept `cssClasses` so styled `iframe` and `video` blocks stay built-in instead of falling back to plugin blocks or rendering nothing.
- A shared round-trip test runs the same fixtures through both converters so they cannot drift apart.
- Stored values are normalized; a value that normalizes to empty is dropped.

### Rendering

- Built-in components (`Block.astro` for paragraphs, headings and single-paragraph blockquotes, `BlockquoteGroup.astro` for multi-paragraph blockquotes, `OrderedList.astro` and a new `BulletList.astro` for lists, `Image.astro`, `Gallery.astro`, `Code.astro`, `Break.astro`, `Embed.astro`, `Video.astro`, `Table.astro`, `HtmlBlock.astro`, `Iframe.astro`, `File.astro`, `Pullquote.astro`, `Columns.astro`, `Cover.astro`, `Buttons.astro`, `Button.astro`) add the normalized classes to the outer element, after their own classes.
- Lists place `cssClasses` on `<ol>` or `<ul>` (read from the list's first direct item) rather than on individual `<li>` elements. `BlockquoteGroup.astro` places `cssClasses` on the outer `<blockquote>` rather than on the inner `<p>` elements.
- Plugin block components receive `node.cssClasses` unchanged and decide how to render it. A helper `blockClassList(node)` is exported for them.
- Rendering outputs every normalized class, registered or not, so removing or renaming a plugin never changes stored content.

### API, MCP and import

- Content APIs and MCP tools accept and return `cssClasses` like any other Portable Text field.
- Today the server accepts any extra block field unchanged: the `portableText` schema in `schema/zod-generator.ts` validates only `_type` and `_key` and passes everything else through (`.loose()`). Measured: a value containing quotes, angle brackets and 200 characters is stored as sent. This RFC adds normalization of `cssClasses` on every block, including nested ones, to the same write path, so stored content is always canonical. Other extra fields keep passing through.
- The Gutenberg converter maps a block's `className` to `cssClasses` for every block type it converts. For `core/list` and `core/quote`, it writes `cssClasses` onto every direct item or quoted paragraph block it emits. WordPress `is-style-*` classes are kept as classes; the existing button variant mapping stays.

## Compatibility and migration

- Additive. Existing content has no `cssClasses` and renders exactly as before.
- No database migration: Portable Text is stored as JSON.
- New `admin.blockStyles` is optional; plugins without it are unaffected.
- Rollback: an older EmDash version still renders content correctly but drops `cssClasses` the next time an entry is saved in its editor. The changeset calls this out.
- Sites that already render a custom `cssClasses` field through their own Portable Text components keep working; built-in components now also output the classes, which the changeset documents.

## Security and privacy

- Content authors can already change rich text; this adds no new permission. Plugins declaring styles need no capability beyond the existing admin manifest.
- Class names come from untrusted input (content, imports, API, plugin manifests). Because the server stores extra block fields unchanged today, content written before this feature or by an older version can already hold arbitrary `cssClasses` strings. Render-time normalization is therefore required, not only write-time normalization. The token allowlist and Astro attribute escaping keep the values inside the `class` attribute; no `style`, no other attributes.
- Classes can still hook into site JavaScript or utility frameworks (for example a class the site uses as a JS trigger). Documentation tells site owners that any author can apply any class through the API.
- No personal data involved.

## Performance

- No new database queries on any route, logged-in or logged-out.
- Rendering adds one string normalization per block. Measured with a prototype of the proposed normalization (token character check, deduplication, 32-token cap) over 1,000 blocks, a third without classes, a third with one class and a third with five including utility syntax: median 0.16 ms, maximum 0.29 ms over 20 runs, after warm-up (Node 22.23, Apple M2 Max). The implementation pull request repeats the measurement in workerd.
- Server writes add the same normalization per block; the cost is of the same order.
- The admin manifest grows by the size of the declared styles.

## Failure handling

- Invalid stored values are normalized at render time, so a bad import cannot break a page.
- Invalid plugin declarations are skipped with a warning; the rest of the plugin loads.

## Verification

- Converter round trips through both converters for every built-in block type (including `iframe`, `video` and `htmlBlock`), lists (nested, adjacent with different classes, and with first item removed), multi-paragraph blockquotes (same classes grouped, different classes split), nested blocks, plugin blocks and unknown blocks, with and without `cssClasses`, including malformed values. Baseline on `main` (83c764e41): paragraph, heading, image, code and separator lose the field in both converters; plugin blocks keep it in the editor converter. These cases become the regression tests.
- Read-modify-write: an entry with classes loaded and saved without changes keeps them byte-for-byte.
- Render tests for every built-in component, including `<ol>`/`<ul>` and `BlockquoteGroup` (classes on outer element only, not duplicated on inner `<li>` or `<p>`), and the default case producing no `class` change.
- Normalization tests with hostile input (quotes, angle brackets, `=`, `&`, Unicode, very long values, more than 32 tokens) and with utility-class syntax that must be kept.
- Admin tests: control hidden without styles, filtering by `blocks`, toggling (including two active styles that share a class), "Other classes" removal, Enter split dropping classes on paragraphs/headings while keeping them on outer quotes/lists, external HTML paste ignoring `class` and internal copy/paste preserving `data-emdash-css-classes`, and Arabic/RTL layout.
- Gutenberg import fixtures with `className` on several block types, including `core/list` and `core/quote`.
- Workerd test of the manifest pipeline for a sandboxed plugin.

## Rollout and implementation

1. Storage and rendering: normalization helper, generic handling in both converters, allowlist updates for built-in `iframe` and `video` guards, server write normalization, built-in component output (including `BulletList.astro`), API/MCP round trip.
2. Registration and editor UI: `admin.blockStyles`, manifest pipeline, editor control and split/paste handling in both editors.
3. Gutenberg importer mapping and documentation (site styling guide, plugin API reference).

Each slice is a separate implementation pull request and is useful on its own: slice 1 already lets imports and the API keep classes.

## Alternatives

- **Free-text "CSS classes" field on every block** (WordPress "Additional CSS class(es)"). Simple, but authors must know class names, typos fail silently, and theme changes leave dead classes. Can be added later on the same storage if needed.
- **Images only** (Discussion #3871). Smallest change, but every other block type would need the same work again, with a second field name.
- **Style IDs instead of classes** (`blockStyle: "site-styles:narrow"`). Decouples content from CSS, but content renders unstyled when the plugin is removed, and sites cannot style imported WordPress classes.
- **Storage outside the entry, keyed by block `_key`.** Classes would not follow revisions, duplication or copy and paste.
- **Inline `style` field.** Conflicts with Content Security Policy and mixes presentation into content.

## Drawbacks

- Content now references site CSS. A theme change can leave classes without styles; they stay harmless but visible in "Other classes".
- Every built-in block component gains a class output that has to be maintained.
- A new public plugin API surface (`admin.blockStyles`) that has to stay stable.

## Open questions

None that affect the public contract. Decided during drafting:

- No free-text class field in this RFC; imported classes can be removed, and a free-text field can follow later.
- Styles are declared by plugins only, not in `emdash()` integration config.
- Token rules allow utility-class syntax (32 tokens, 128 characters each).
- The `blocks` filter uses stable block kind names rather than Portable Text `_type` or editor node names.
