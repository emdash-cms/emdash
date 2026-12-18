---
title: Preview plugin blocks in the slash menu
type: feature-plan
status: proposed
authors:
  - Selman Şen (@selmansen)
discussion: https://github.com/emdash-cms/emdash/discussions/4880
initiative: null
created: 2026-12-16
---

# Preview plugin blocks in the slash menu

## Problem and user case

Plugin blocks (`admin.portableTextBlocks`) appear in the Portable Text slash menu with a label, an icon and a description. The menu footer cuts the description to one line. Editors cannot see what a block looks like until they insert it, so on a site with many plugin blocks ("Banner", "Feature cards", "Section heading", "Checklist", …) they insert blocks to find out and delete the wrong ones. "Which block is the one that looks like this?" is the question our editors ask most.

#4747 asks for a preview of a block after it is inserted (the card in the editor). This plan is about choosing a block before inserting it. The same preview page can serve both.

## Proposed behavior

A plugin block can declare an optional `preview` URL. The site serves that page; it shows the block, typically rendered with sample content by the same component the site uses on the front end.

```ts
admin: {
  portableTextBlocks: [
    {
      type: "feature-cards",
      label: "Feature cards",
      icon: "squares-four",
      description: "Three to six cards with an icon, a title and a short text.",
      preview: "/_previews/blocks/feature-cards",
      fields: [/* … */],
    },
  ],
}
```

When at least one item in the open slash menu has a `preview`, the menu gets a pane next to the list, from the `sm` breakpoint up:

- For the selected item with a `preview`, the pane shows the page in an iframe laid out at a fixed width (1024 px) and scaled down to the pane width, top first, with the item's title and description (up to two lines) below it.
- For a selected item without a `preview` (core blocks, or plugin blocks that do not set one), the pane shows the item's icon, title and description.
- Each preview iframe stays mounted while the menu is open, so moving back to an item shows its preview at once instead of reloading it.

When no item has a `preview`, the menu looks and behaves exactly as today. Below `sm` the pane is not shown.

## Goals

- Editors can see what a plugin block looks like before inserting it, without leaving the editor.
- The preview always matches the site's current design, because the site renders it.
- Sites and plugins that set no `preview` see no change.
- Keyboard use of the slash menu does not change.

## Non-goals

- Rendering blocks inside core. Core does not know how a site renders a plugin block; it only shows a URL the site provides.
- A preview of an inserted block in the editor (#4747).
- Previews for core block types (paragraph, heading, image, …).
- Generating sample content. The site or plugin chooses what the preview page shows.

## Interfaces and compatibility

- `PortableTextBlockConfig` gets one optional property:

  ```ts
  /**
   * URL of a page that shows the block, such as a render with sample
   * content. The slash menu shows it next to the list. Same-origin paths
   * are recommended.
   */
  preview?: string;
  ```

- The admin's plugin block definition (`PluginBlockDef`) and the slash command item carry the same optional `preview`.
- No runtime change in `emdash` is needed to deliver the value: the manifest already passes the block config to the admin as it is.
- No stored data, migrations or defaults change. The change is additive; existing configs keep working.

## Errors and edge cases

- **The page fails to load or returns an error:** the iframe shows whatever the site returns; the list keeps working. The pane does not block insertion.
- **Slow pages:** the pane is empty until the page has loaded; the list and insertion are not delayed.
- **Access control:** the iframe loads with the editor's own cookies, so a site can restrict preview pages to signed-in users (we allow Contributors and up). A page that refuses the request shows the site's response.
- **Interaction:** the iframe has `pointer-events: none`, `tabIndex={-1}` and the pane is `aria-hidden`, so it never takes focus or clicks from the menu. Screen readers keep the list and its footer description as today.
- **Untrusted URLs:** `preview` comes from site configuration or an installed plugin, like the rest of the block config, so it is as trusted as the plugin. Same-origin paths are recommended. Whether core should add a `sandbox` attribute is an open question below.
- **Many blocks:** only items the editor has selected while the menu is open get an iframe; nothing is preloaded for the whole list.
- **Tall blocks:** the pane shows the top of the page, clipped to its height.

## Verification

- Unit tests: a slash item built from a plugin block keeps its `preview`; without any `preview` the menu renders without the pane (snapshot or DOM check equal to today's markup).
- Component tests: moving the selection with the arrow keys switches the pane to the selected item; an item without `preview` shows its icon; a previously shown iframe is reused, not recreated; the pane is `aria-hidden` and not focusable.
- Manual: a site with previews and one without, in light and dark mode, at widths below and above `sm`, plus an RTL locale.

We have run this as a local patch on `emdash` and `@emdash-cms/admin` since November 2026 (now on 1.7.0), in the shared packages we use for our EmDash sites.

## Open questions

- Should the fixed layout width (1024 px) be configurable per block, for blocks designed for narrow columns?
- Should the URL be resolved relative to the admin base, or must it always be an absolute path?
- Should the iframe get a `sandbox` attribute? Previews that need scripts (for example interactive blocks) would need `allow-scripts`, and same-origin pages that read the session would need `allow-same-origin`, which together remove most of the protection.
