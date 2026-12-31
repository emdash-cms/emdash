---
"emdash": patch
"@emdash-cms/admin": patch
---

Fixes View Live and Playground previews switching back to published content when edit mode is turned off or the page reloads. Saved drafts, including code blocks, remain visible without editing controls. Ordinary public URLs still show published content, and View Live draft access requires an authenticated editor.

View Live now opens an editor draft preview using `?_edit=1`; toggling editing preserves that parameter. To check the published page, open the public URL without `_edit` and with edit mode off. In every toolbar mode, including the default server mode where `_edit` was previously ignored, non-editors opening these URLs are redirected to the public URL without `_edit`.
