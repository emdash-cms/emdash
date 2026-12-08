---
"emdash": minor
---

Lets a menu item update change what the item links to. `PUT /_emdash/api/menus/{name}/items/{id}` now accepts `type`, `referenceCollection` and `referenceId`, and accepts `null` for `referenceCollection`, `referenceId` and `customUrl`. Send them together to switch an item between a custom link and an entry, term or listing page, for example `{ "type": "page", "referenceCollection": "pages", "referenceId": "…", "customUrl": null }`. Send `type` whenever you send `referenceCollection` or `referenceId`, and a `type` other than `custom` needs the reference it links through: `referenceId` for `page`, `post` and `taxonomy`, or `referenceCollection` for `collection`. Updates that leave these fields out behave as before.
