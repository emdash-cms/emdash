---
"emdash": patch
---

Fixes rich text read through the CLI, MCP content tools, `EmDashClient`, or `portableTextToMarkdown` from `emdash/client` ending a preserved block's `<!--ec:block ... -->` comment early when the block's data contains `-->`. Markdown output now writes `<` and `>` in preserved block data as `<` and `>`, which read back to the same block. Markdown written by earlier versions still reads back unchanged.
