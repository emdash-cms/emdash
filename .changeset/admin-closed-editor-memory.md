---
"@emdash-cms/admin": patch
---

Fixes a memory leak in the admin's rich text editor. Once Backspace removed an empty line after an image, divider or embed, the editor stayed in memory after you left the entry, along with its content, its undo history and, with collaborative editing, its shared document. A long admin session used more memory with each entry edited that way.
