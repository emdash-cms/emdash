---
"emdash": patch
---

Fixes plugin start-up throwing an unnamed `TypeError` when a plugin's `portableTextBlocks` contains a `null` block or field. The `dark_action_id` check now skips those entries, so they reach the editor as before.
