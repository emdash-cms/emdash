---
"@emdash-cms/blocks": patch
---

Fixes the Block Kit `code` block so a line longer than the screen scrolls inside its own box instead of widening the admin page. On a phone, a plugin page with a long command or hash made the whole page scroll sideways. The block now renders its own scrollable `<pre>` rather than Kumo's deprecated `CodeBlock`, with the same border, padding and colors.
