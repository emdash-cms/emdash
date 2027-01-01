---
"emdash": patch
---

Fixes Portable Text bodies disappearing when visual editing is enabled in the dev server. The inline editor now shares a single ProseMirror instance instead of failing with a duplicate keyed-plugin error.
