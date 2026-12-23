---
"@emdash-cms/admin": minor
---

Adds editing in the content editor's header, so writers can set an entry's terms, bylines and publication date where the page shows them, with the settings panel open or closed.

- **Terms:** Select **Add tag**, or the plus button after the last tag, to search, choose and create terms. With several taxonomies, the menu can show one at a time. This also works on a new entry before its first save, in the header and in the settings panel's **Taxonomies** section.
- **Bylines:** Add, remove and reorder the people credited on the entry. An automatic byline stays when you add another one. Roles and profiles stay in the settings panel.
- **Date:** Select the date to change it, or the scheduled date and time to change or remove the schedule.

Terms still save as soon as you choose them. On a published entry, readers see the change without **Publish changes**, and a message says so. A draft no longer shows a message when its terms are saved. If a change can't be saved, the terms go back to what they were, and a message names the ones that weren't saved. Press Ctrl+Z, or Cmd+Z on a Mac, to undo a change to the terms or bylines.

On a wide screen with a mouse, a new entry opens with the cursor in its title. The Up and Down arrow keys move between the title, the header's other text and the body. Enter at the end of a header text such as an excerpt goes on too, and Shift+Enter starts a new line.

Header fields and parts without a value show a prompt such as **Add tag** or **Add byline**. To remove a prompt that your page doesn't need, leave that part out of the collection's `editorLayout.header`.
