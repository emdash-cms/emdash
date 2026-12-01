---
"@emdash-cms/admin": patch
---

Fixes co-editing losing or doubling text in a rich text block that people edit at the same time. It happened when two people started typing into the same empty block at the same moment, whether they kept typing or a third person typed into it, and when one person's change added or removed a line break near text another person was typing.
