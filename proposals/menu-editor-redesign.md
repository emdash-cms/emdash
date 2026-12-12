---
title: A simpler menu editor and Menus list
type: feature-plan
status: implemented
authors:
  - Noah Pham (@khoinguyenpham04)
discussion: null
created: 2026-11-27
---

# A simpler menu editor and Menus list

## Problem and user case

Editors build a site's header, footer and sidebar navigation in the admin's menu editor. Each entry takes its own trip through a dialog, nesting takes one Edit dialog per item, and most rows don't say what they link to.

- **Adding items.** **Add Content** opens a picker that adds one entry and closes. The picker lists entries only, so taxonomy terms and archive pages ("All Posts") can't be added from the admin, though the API and the site support both. **Add Custom Link** opens a second dialog that requires a URL, so editors type `#` to make a dropdown parent.
- **Nesting and order.** Each item is a separate bordered card with Move up and Move down buttons, which move an item among its siblings only. The only way to nest an item is the **Parent** select in the Edit dialog.
- **Reading the menu.** Custom links show their URL. Other items show a badge with their collection or taxonomy slug, such as `posts` or `category`, instead of the page they link to. An item that links to a draft, a trashed entry or a deleted term looks like any other row, though the site leaves it out of the menu.
- **The Menus list.** Every card has the same layout, with a label, the menu's name, an item count, and Edit and Delete buttons. None shows what's in the menu.

## Proposed behavior

Both pages keep their routes and breadcrumb trail. The editor keeps its rename and translation controls. The implementation, emdash-cms/emdash#5159, has screenshots of every screen and a live preview.

### The menu editor

The page header shows the menu's label with the rename button after its last word. When the menu has items, the header also has one **Add items** button. The "Edit menu items" subtitle, **Add Content** and **Add Custom Link** go away.

The items are one list card. Each row is 44px tall, a line separates each top-level item, together with the items nested under it, from the next, and each nesting level indents the row by 24px. Clicking anywhere on a row, outside its handle and "⋯" menu, opens the Edit dialog. A row shows:

- a drag handle, which appears when the pointer is over the row or the handle has focus, and always on a device with a touchscreen, including touchscreen laptops;
- an icon for what the item links to: a page, another entry, a listing page, a term (a folder icon for a hierarchical taxonomy, a tag icon otherwise), a custom link or a heading;
- the item's label;
- where the item goes, in muted text, plus an icon when the link opens in a new tab:
  - a custom link's URL;
  - an entry's path, built the way the content editor's View link builds it: from its collection's URL pattern (with `{id}` and date tokens) and slug, or `/{collection}/{slug}` when the collection has no URL pattern, plus the menu locale's prefix on multilingual sites;
  - "All {collection}" for a listing page;
  - "{taxonomy} · {term}" for a term;
  - "Heading" for a custom item whose URL is empty or `#`;
- a status badge when the site leaves the item out: the content list's **Draft** or **Scheduled** badge for an unpublished or scheduled entry, or a red **In trash** or **Not found** badge with an icon. The editor rechecks these each time it opens, so an entry published or trashed elsewhere in the admin doesn't keep a stale badge;
- a "⋯" menu with **Edit**, **Add item inside**, **Move up**, **Move down**, **Indent**, **Outdent** and **Delete**.

```text
⠿  ⛓  Home                 /                                   ⋯
⠿  ≡  Blog                 All Posts                           ⋯
⠿     📁 Development       Categories · Development            ⋯
⠿  T  Resources            Heading                             ⋯
⠿     ▤ Work in progress   /posts/work-in-progress   [◌ Draft] ⋯
⠿     ⛓ Docs               https://docs.example.com  ↗         ⋯
```

The site also leaves out everything nested under a hidden item. Only the hidden item shows a badge. Rows don't show an item's CSS classes; the Edit dialog does.

**Drag and drop.** Dragging a row up or down reorders it, and dragging it sideways changes its depth in 24px steps. Rows stay in place while a row is dragged, and the dragged row fades. A line under the row it would follow, or above the first row at the top of the list, marks the landing spot and starts at the indent of the depth it will take, and the row it would nest under is tinted. Dragging sideways moves where the line starts. A dragged parent carries its children, and the lifted row follows the pointer in an overlay, which disappears on drop without animating back. A drop sends one reorder request with every item's parent and position. The list updates at once. If the request fails, the list goes back to the order before that move and an error toast reads "Couldn't save the new order" with the server's message. Reorders are sent one at a time, and after the last queued one, whether it succeeded or failed, the editor reloads the menu. A successful reorder shows no toast. A dropped row sits at least as deep as the row below it, so a spot can't take a drop when that would put the row or its children below the third level: the line doesn't show there. A drop that leaves every item in place sends no request.

**Keyboard and screen readers.** The handle is a button. Space or Enter lifts the row, the up and down arrow keys move it past one row, the left and right arrow keys change its depth, Space or Enter drops it, and Escape cancels. The left and right keys and the sideways drag mirror in right-to-left layouts. A screen reader hears where the row is, such as "Docs is inside Resources, position 2 of 2." The drop line moves with the keys, and the arrow keys skip spots that can't take a drop. The "⋯" menu offers the same moves without a drag, announces the row's new place each time ("Contact is at the top level, position 1 of 3."), and keeps focus on the moved row's menu button.

**Depth.** The editor builds menus up to three levels deep: the top level and two nested levels. Indent, a sideways drag and **Add item inside** stop at the third level.

**Adding items.** **Add items** opens one dialog with a fixed width and a fixed list height, so it doesn't change size while the editor types or results load. The search field has focus when it opens (the Label field for Custom link and Heading), except on touch screens, where that would raise the keyboard over the dialog.

- A **Source** select lists each collection that isn't marked hidden, each taxonomy, **Listing pages** (such as "All Posts"), **Custom link** and **Heading**. The dialog opens on the last source used in this browser.
- A search field searches the collection on the server, or filters terms and listing pages in the browser. A collection lists 50 entries at a time, with **Load more** at the end of the list. Results load with skeleton rows.
- Each result has a checkbox, its title, the path the site will link to, a Draft or Scheduled label when it isn't published, and **In menu** when the menu already links to it. Picks stay checked while the editor switches sources.
- **Custom link** shows a Label field, a **Link** field and **Add another link**, which adds the link to the picks and clears the fields for the next one. The Link field searches and offers **Use the page** as it does in the Edit dialog, but has no chevron and no list before anything is typed, since **Source** already lists the site's pages. Picking something on the site fills an empty Label with its title. **Heading** shows a Label field and **Add another heading**, and adds a custom item without a URL. A link or heading typed into the fields counts as a pick even before **Add another link** or **Add another heading**: the footer button adds it, or points at the missing field. Switching to another source keeps a complete one in the picks.
- The footer has an **Add to** select, with **Top level** and then every item that can take children, indented by depth. **Add item inside** opens the dialog with that item already chosen. The footer also shows "3 selected" and the **Add 3 items** button.

Confirming creates the items in the order they were picked, under the chosen parent. The picks and fields lock until it finishes. It shows one toast, "Added 3 items", and the editor scrolls to the new rows and briefly highlights them.

**Editing an item.** The Edit dialog has these fields:

- **Label**, which has focus when the dialog opens, except on touch screens.
- **Link**. For an entry, listing page or term it's a summary with the item's icon, title, the destination shown in its row and its status badge. Entries and terms also have **Open**, which goes to the entry's editor or the taxonomy's page so a draft can be published there (if the dialog has unsaved changes, it asks before leaving). All three have **Change**, which opens the search without letting go of the link. The item keeps its link until something else is picked or typed. An X button in the field ("Keep current link"), or Escape once the list is closed, goes back to it, and saving with the search empty keeps it. For a custom link it's a text field. Opening the field before anything is typed, by clicking it, its chevron, pressing ArrowDown or pressing **Change**, lists the five most recently updated entries of each visible collection and every listing page, grouped as search results are. Terms appear once the editor types. Typing searches the site: up to five entries per visible collection, matching terms and matching listing pages, grouped by source with each result's path and a Draft or Scheduled label. Picking one links the item to it, so the link follows the entry's slug and URL pattern. Anything else typed stays a URL. A heading's Link is empty, with the hint "Add a URL or pick a page to turn this heading into a link.", and entering a URL or picking something turns the heading into a link. Typing a full URL, or text that starts with `#`, doesn't search, and a path searches by its last segment.
- When a typed site path already goes to an entry, a listing page or a term, the field says "This is a typed URL for the About page. It stops working if the page's URL changes." with **Use the page**. The match reads the path back through each collection's URL pattern (or `/{collection}/{slug}`), `/{collection}` for a listing page and `/{taxonomy}/{slug}` for a term, and only counts an entry whose own path, built as in the row, is the typed path with or without the menu's locale prefix. Paths compare after percent-decoding each segment, so `/posts/%C3%BCber` pasted from the browser matches the slug `über`, while an encoded slash still can't stand in for a segment break. When nothing matches, it follows one enabled, non-pattern redirect from that path, so a link typed before a slug change still finds the entry. A URL with a query or fragment, or one on another site, gets no suggestion.
- **Open in new tab**, except on a heading until it gets a link. Turning it off clears the item's target.
- **CSS classes**.

The **Parent** select goes away, because dragging and the "⋯" menu set an item's place.

**Empty menu.** A menu with no items shows a small drawing of a site header with an empty slot, "No menu items yet", "Add pages, posts, categories, or links to build this menu." and **Add items**.

### The Menus list

Menus show as cards in a grid of columns at least 18rem wide, as many as the page fits. Each card has:

- a drawing of a small site whose header shows the menu's top-level items, in order, with a caret on items that have children. The first item is highlighted, and a menu with no items shows an empty slot;
- the menu's label, up to two lines, as a link to its editor that covers the whole card;
- the item count, after the sidebar's Menus icon, and the menu's name, after a code icon. Hovering the name shows the text Themes load this menu with getMenu("primary"), with the menu's name. The count is left out when the API doesn't return one, instead of showing "0 items";
- the locale badge, on multilingual sites;
- a "⋯" menu with **Edit** and **Delete**. Delete opens the existing confirmation.

**Create Menu** opens the existing dialog. The Label field has focus, except on touch screens, and the Name fills itself in from the Label ("Footer links" becomes `footer-links`) until the editor changes it.

A card loads its menu's items when it comes within one screen height of the viewport, so a long list doesn't load every menu at once. The menu editor shows that cached response at once and reloads the menu when it opens.

With no menus, the page shows the same empty-slot drawing, "No menus yet", "Menus hold the links in your site's header, footer and sidebars. Create one, then add pages, posts and links to it." and **Create Menu**.

### Small screens, long names and right-to-left

- Labels take the row first. The destination fills the space that's left and disappears when less than 4rem remains, so a long label never shares the row with a cut-off "/…".
- A cut-off label or destination shows its full text on hover.
- Labels, menu names and the parent options in **Add to** keep their own text direction, so a Latin label in an Arabic admin, or an Arabic label in an English one, keeps its word and punctuation order.
- At 320px wide the list keeps every row's "⋯" menu on screen, and the Menus list shows one card per row.

## Goals

- Add entries, terms, listing pages, custom links and headings from one dialog, several at a time, under a chosen parent.
- Reorder and nest items by dragging, by keyboard, and from each row's menu.
- Show where every item goes, and flag items the site leaves out.
- Keep links to the site's own pages connected to those pages, so slug and URL pattern changes don't break the menu.
- Make menus on the Menus list recognizable by their contents.
- Support phone widths, right-to-left languages, screen readers and keyboard users.

## Non-goals

- Changes to the MCP server, stored data or how the site renders menus. The REST API gains one additive change, under Interfaces.
- Turning a link into a heading from the Edit dialog. An empty Link is refused on a link, as before, so a stray clear can't silently change the item. Editors delete the link and add a heading.
- Resolving item targets on the server. The admin resolves them in the browser. See Open questions.
- A depth limit stored on the menu or set by the theme.
- Staged edits with one Save button. Each add, edit, delete and reorder saves at once, as it does today.
- Changing `ContentPickerModal`, which reference fields still use.

## Interfaces and compatibility

- **Public interfaces.** `PUT /_emdash/api/menus/{name}/items/{id}` accepts `type`, `referenceCollection` and `referenceId`, and accepts `null` for `referenceCollection`, `referenceId` and `customUrl`, so an item can switch between a custom link and an entry, term or listing page. A `type` other than `custom` must come with the reference it links through: `referenceId` for `page`, `post` and `taxonomy`, `referenceCollection` for `collection`. `referenceCollection` and `referenceId` are refused without `type`, so a bare reference change can't hide an item. Sending `type` replaces the item's whole link: any of `referenceCollection`, `referenceId` and `customUrl` that the update leaves out is cleared, so a type switch can't keep the old link's reference. `type: "custom"` without a `customUrl` turns an item into a heading through the API. Updates that leave these fields out behave as before. There's no new configuration, route, stored data or exported component.
- **Requests.** Resolving targets adds admin requests, all on logged-in admin routes:
  - one `GET /_emdash/api/content/{collection}/{id}` per item that links to an entry, cached for a minute, shared between rows, and rechecked each time the editor opens. In a translated menu, when that returns a row in another locale, one `GET /_emdash/api/content/{collection}/{id}/translations` and one `GET` for the menu locale's row follow;
  - when that returns 404, trash list requests for the collection, 100 entries at a time through the whole trash, to tell "In trash" from "Not found";
  - one taxonomy definitions request, cached for a minute and shared between the rows, the Link field and **Add items**;
  - one terms request per taxonomy that the menu's term items use, or for every taxonomy when a term item was saved without its taxonomy name;
  - in **Add items**, one content list request per 50 entries of a collection, and one per search;
  - in the Link field, once it's typed into or opened, one content list request per visible collection per search (five results each), sent 250 ms after typing stops, with terms filtered from the terms lists, which load once per taxonomy on the first search and stay cached for a minute. In the Edit dialog, opening the empty field sends one content list request per visible collection for its five most recently updated entries;
  - for a typed site path, one content `GET` by slug or id per collection whose URL pattern matches it, for the path with and without the locale prefix; a terms request when it has the shape `/{taxonomy}/{slug}`; and, when nothing matches, one redirects list request, then the same lookups for the redirect's destination;
  - on the Menus list, one `GET /_emdash/api/menus/{name}` per card as it nears the viewport.

  Anonymous page renders don't change, so the logged-out query count doesn't change.

- **Depth.** The API accepts any depth, and menus created through the API or MCP can be deeper than three levels. The editor shows those items at their depth but never moves an item below the third level. Lifting an item that sits deeper and dropping it in place moves it up to the third level, When the row below it is as deep, that spot can't take a drop. A parent whose own subtree is already three or more levels deep can only be dropped at the top level.
- **Custom link fields at creation.** The old custom link dialog set the link's target and CSS classes when it was created. The new dialog takes a label and a link, a URL or something on the site, and **Open in new tab** and **CSS classes** are set from the Edit dialog afterwards.
- **Opening in a new tab.** Choosing "Same window" in the old Edit dialog sent no target, so a link that opened in a new tab couldn't be switched back. Turning **Open in new tab** off clears the target.
- **The playground's starter menu.** About is now a page link and Posts a listing-page link, so the preview shows links that follow their pages. Templates keep their typed links.
- **Translations.** New strings come from the rows, the two dialogs, the empty states, the status badges and the drag announcements. These strings become unused in the catalogs: "Add Content", "Add Custom Link", "Edit Menu Item", "Edit menu items", "No parent (top level)", "Target", "Same window", "New window", "CSS classes:", " (opens in new window)", "Order saved", "Menu order has been updated.", "Item added", "Menu item has been added.", "Couldn’t add the menu item", "Change this item's label, link and place in the menu.", "Link to any page by its address, on this site or another.", the old placeholders "Home" and "https://example.com or /about", "Add links to build your navigation menu", "Create your first navigation menu to get started" and "Delete {0} menu". "Parent" stays, because the taxonomy term editor uses it.
- **Tests and baselines.** The Menus browser tests and the menu helpers in `e2e/fixtures/admin.ts` find controls the redesign removes: **Add Custom Link**, the card's "Delete {name} menu" button, the bordered item rows and their buttons, and the card's trash icon. They move to the new controls. The visual regression tests for the Menus page need new left-to-right and right-to-left baselines.

## Errors and edge cases

- **Partial add.** Items are created one at a time. If a request fails, the items already created stay in the menu and leave the picks, the rest stay picked, and the dialog stays open with the server's error.
- **Overlapping reorders.** Two quick moves send two reorder requests, one after the other. After the last one, whether it succeeded or failed, the editor reloads the menu, so the list shows what the server saved. That reload also covers a move made right after an add or delete.
- **Unknown targets.** An entry that returns 404 and isn't in the trash shows "Not found". An entry that returns 404 when the trash can't be read also shows "Not found". A term that no longer exists shows "Not found". While a target loads, and when its request fails for any reason other than 404, the row shows its label and icon without a destination or badge.
- **Multilingual sites.** The admin resolves targets in the browser and doesn't apply every rule the site uses, so on some sites a row can disagree with the site:
  - an entry's path includes the menu locale's prefix, but not the site's trailing-slash setting or custom locale path segments;
  - an entry shows the menu locale's translation, or the source when only the source is published, while the site follows its whole locale fallback chain, so on a site with three or more locales a row can say "Draft" when the site shows a published translation in a third locale;
  - an entry is found through its source row, so when the source is trashed or deleted while a translation is live, the row says "In trash" or "Not found" though the site renders the translation;
  - terms are looked up in the menu's locale only, while the site falls back to another locale's term, so a row can say "Not found" for a term the site renders.

  Server-resolved targets, in Open questions, would remove these differences.

- **Orphaned items.** An item whose parent no longer exists shows at the top level, where the site renders it. The next reorder saves it there.
- **Cycles.** Items in a `parentId` cycle from older writes don't show in the editor or on the site, and reorders leave them out.
- **Deleting a parent.** The confirmation says the item's nested items are removed with it.
- **Duplicate labels.** Two items with the same label show their destinations in the list, but the **Add to** select shows labels only.

## Verification

- Component tests for the editor cover each row kind and its destination, the status badges, a translated menu's rows showing the menu locale's translation or the published source, dividers above top-level items only, the drop line under the row an item would follow and above the first row, starting at the depth it lands, the "⋯" menu's moves and their disabled states, adding several items from mixed sources under a parent, a partial add failure, a failed reorder, a typed custom link added without **Add another link**, the queue button's name for links and headings, picks already in the menu, **Load more**, a scheduled entry, editing an entry, a term, a custom link and a heading, turning a heading into a link, the Link field's search and pick, **Use the page** for a typed path and through a redirect, no suggestion for a query string or another site, a percent-encoded path pasted from the browser, **Change** back to a typed URL, **Change** keeping the link when saved with an empty search, the X button and Escape going back to the saved link, a new link after **Change** on the previous one starting fresh, the starter list when the Edit field opens, no chevron or starter list in Add items, an unchanged link left out of the update, deleting a parent, and the empty state.
- Unit tests for the tree helpers cover the reorder payload after a drop, the row an item lands right after, sideways depth changes clamped to three levels, children moving with their parent, items deeper than three levels, a dragged parent reaching the top of the list while the overlay holds its children, and orphaned and cyclic data.
- Core tests save a custom link as an entry link, change the entry's slug, and check that the rendered menu follows, then switch it back to a URL. Another checks that a type switch clears the old reference. Schema tests refuse a `type` without its reference and a reference without `type`.
- A keyboard test lifts a row, moves and nests it with the arrow keys, drops it, and checks the request and the announcement. The nesting step also runs in a right-to-left layout with the left and right keys swapped.
- Component tests for the Menus list cover the preview's top-level items, a missing item count, the "⋯" menu's Delete confirmation and the empty state.
- Browser tests add items through **Add items**, nest and reorder them from the row's "⋯" menu, delete them, reload, and check that the order persisted.
- Manual checks in light and dark mode, in Arabic, at 320px, at 200% text size, and with worst-case data: long and unbroken labels and URLs, emoji, HTML-like text, a 250-item menu and 120 menus.
- A scripted run of nine editor tasks on a local site with a real mouse, keyboard and touch input: create a menu, add from four sources at once, group items under a heading, reorder, move by keyboard, fix a hidden draft, edit, delete a group and drag on a phone.

## Open questions

- **Server-resolved targets.** The admin menu GET could return each item's resolved title, URL and visibility, resolved the way the site resolves them, in one batched query per type. The menu list could return each menu's top-level labels. Both are additive and logged-in only. They would replace the per-row and per-card requests and the multilingual differences above. Should they be part of this plan or a follow-up?
- **Depth limit.** Is three levels the right fixed limit for the editor, or should a theme or the menu set it?
