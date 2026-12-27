---
"@emdash-cms/admin": patch
---

Fixes the content editor downloading every image in an entry twice, all at once, as soon as the entry opens. Images and videos in the rich text editor now load once, with their current content, and only when they scroll near the screen, so an entry with many images opens with far fewer requests. A replaced file still shows its new version, and gallery previews load lazily too.
