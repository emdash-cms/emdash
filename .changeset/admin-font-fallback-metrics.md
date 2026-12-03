---
"emdash": patch
---

Fixes admin text resizing when Noto Sans finishes loading. The system-font fallback the admin shows first is now sized from the upright Latin face of Noto Sans rather than an italic Cyrillic one, so it closely matches the web font and text barely reflows when the font arrives.
