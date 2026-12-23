---
"@emdash-cms/admin": patch
---

Fixes justified text pasted into the Portable Text editor retaining an alignment that the toolbar cannot control. Pasted paragraphs and headings now keep only left, center, or right alignment in both the admin and public-site inline editors.

Existing saved justification survives editing and saving and still renders on public pages, but is no longer displayed in the editor or included when copying as HTML. The Mod-Shift-J shortcut no longer justifies paragraphs or headings. Table-cell alignment is unchanged.
