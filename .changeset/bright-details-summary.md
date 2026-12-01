---
"@emdash-cms/gutenberg-to-portable-text": patch
---

Fixes WordPress imports dropping the summary text from Details blocks with nested content. Summaries now become editable paragraphs before their answers, preserving inline formatting, links, and line breaks. Details blocks without nested Gutenberg blocks remain HTML blocks.
