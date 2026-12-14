---
"emdash": minor
---

Lets a menu item update change what the item links to. `PUT /_emdash/api/menus/{name}/items/{id}` now accepts `type`, `referenceCollection` and `referenceId`, and accepts `null` for `referenceCollection`, `referenceId` and `customUrl`. Sending `type` replaces the item's whole link: any of `referenceCollection`, `referenceId` and `customUrl` that the update leaves out is cleared. For example, `{ "type": "page", "referenceCollection": "pages", "referenceId": "…" }` turns a custom link into a link to a page. Send `type` whenever you send `referenceCollection` or `referenceId`, and a `type` other than `custom` needs the reference it links through: `referenceId` for `page`, `post` and `taxonomy`, or `referenceCollection` for `collection`. Updates that leave these fields out behave as before.
