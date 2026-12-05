---
"emdash": patch
---

Defers loading `sanitize-html` in `Embed` and `HtmlBlock` until raw HTML sanitization is needed, and defers loading `@emdash-cms/gutenberg-to-portable-text` in `importReusableBlocksAsSections` until reusable blocks are imported. Pages that render Portable Text without inline HTML or provider embed HTML no longer evaluate those parsers on cold start.
