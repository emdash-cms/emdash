---
"@emdash-cms/blocks": minor
"@emdash-cms/admin": minor
"emdash": patch
---

Adds an opt-in `dark_action_id` option to the Block Kit `media_picker` element (`mediaPicker("logo", "Logo", { darkActionId: "logo_dark" })`), so editors can add a dark mode image to a picked image in a plugin's Portable Text block. Setting `dark_action_id` enables the dark mode variant slot and stores the variant's URL beside the primary value under that key, so existing values stay plain URL strings and existing plugins can keep their own key names. Render both with `<Image image={node.logo} darkVariant={node.logo_dark} />`.
