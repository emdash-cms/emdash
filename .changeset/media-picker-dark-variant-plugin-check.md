---
"emdash": patch
---

`definePlugin()` and sandboxed plugin loading now reject a Portable Text block whose `media_picker` has `dark_variant` enabled when its `<action_id>_dark` key is already another field's `action_id`, including inside repeaters. Before, both fields read and wrote the same value; now the plugin fails to load with an error naming the block and the clashing key. Rename one of the fields to fix it.
