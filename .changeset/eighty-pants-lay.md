---
"emdash": patch
---

Fixes `<PortableText components>` mark and inline component overrides being dropped inside multi-paragraph blockquotes and tables, and preserves component overrides in Columns and Cover content. Table cells also apply the site's block-style overrides. `<WidgetArea>` accepts a `components` prop to apply the same overrides to content widgets.
