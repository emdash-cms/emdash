---
"@emdash-cms/admin": minor
---

Redesigns the admin's menu editor and Menus list so editors can build navigation with fewer dialogs.

- **Add items** opens one dialog that adds entries from any visible collection, taxonomy terms, listing pages ("All Posts"), custom links and headings. Editors can pick several items from different sources and add them together at the top level or inside a chosen item. Each pick shows the path it links to, and picks already in the menu are marked.
- Menu items appear in one list, with a divider between top-level items; nested items stay grouped under their parent. Drag a row to reorder it, or drag it sideways to nest it; a line marks where it will land and starts at the depth it will land at. The same moves work from the keyboard through the row's drag handle and from each row's "⋯" menu.
- Each row shows where the item goes, such as a URL, an entry's path, "All Posts" or "Categories · Design". A badge marks items the site leaves out: the content list's Draft or Scheduled badge, or In trash or Not found when the linked entry is gone. The Edit dialog links to the entry or taxonomy so the problem can be fixed there.
- A menu item's **Link** field searches the site's entries, terms and listing pages as the editor types, in **Add items** and in the Edit dialog. Picking one links the item to it, so the link follows the entry's slug and URL pattern. When a typed URL already goes to something on the site, including through a redirect, the field offers **Use the page**. **Change** in the Edit dialog switches what an existing item links to, keeping the current link until another is picked, and opening the field there lists recently updated entries and the listing pages.
- Menus list cards show a small drawing of each menu's top-level items.

Stored menus and site rendering don't change. A few editing behaviors do:

- The Edit dialog no longer has a **Parent** select. Drag the item or use its "⋯" menu to move it.
- New custom links take a label and URL. Set **Open in new tab** and **CSS classes** from the Edit dialog after adding the link.
- Turning **Open in new tab** off now clears the link's target, so a link that opened in a new tab can switch back.
- The editor nests items up to three levels deep. Deeper items created through the API or MCP still appear at their depth, but the editor doesn't move an item below the third level.
