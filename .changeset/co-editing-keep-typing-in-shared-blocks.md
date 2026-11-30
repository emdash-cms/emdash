---
"@emdash-cms/admin": patch
---

Fixes co-editing losing or doubling text in a rich text block that two people edit at the same time. It happened when both started typing into an empty block at the same moment and then kept typing, or when one person's change added or removed a line break near the text the other was typing.
