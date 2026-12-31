---
"@emdash-cms/admin": minor
---

Adds editing an entry's terms in the content editor's header, where the page shows them, with the settings panel open or closed. Select **Add tag**, or the plus button after the last tag, to search, choose and create terms. With several taxonomies, the menu can show one at a time.

Terms still save as soon as you choose them. On a published entry, readers see the change without **Publish changes**, and a message says so. A draft no longer shows a message when its terms are saved. If a change can't be saved, the terms go back to what they were, and a message names the ones that weren't saved. Press Ctrl+Z, or Cmd+Z on a Mac, to undo a change to the terms.

You can now choose terms for a new entry before its first save, in the header and in the settings panel's **Taxonomies** section.

An entry without terms shows a prompt such as **Add tag** in the header. To remove a prompt that your page doesn't need, leave that part out of the collection's `editorLayout.header`.
