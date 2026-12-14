---
"emdash": minor
---

Adds a declared contract for every plugin hook. Native and sandboxed plugins receive the same event: the fields documented for the hook, filtered by the capabilities the plugin declares. EmDash reads each handler's return value against the shape the hook accepts.

- A content entry's `byline` and `bylines` in content hook events need the `bylines:read` capability. Entry IDs, revision IDs, other entry metadata, and `actor` are delivered as before.
- In `media:afterUpload` events, `media.url` for a plugin without the `media:bytes:read` capability is the authenticated asset URL that `ctx.media.get()` returns, `/_emdash/api/media/asset/{id}/{filename}`. Plugins with `media:bytes:read` receive the file URL the host stores, which can name the file's storage key.
- `page:metadata` and `page:fragments` events gain `page.preview`, which is `true` when the page renders a draft through a preview link. `page.url` keeps its query string. The `_preview` parameter keeps its name and loses its value.
- Each plugin receives its own copy of the page context, so a handler that changes it does not affect other plugins or the rendered page.
- `content:beforeSave` applies a returned string `slug` along with the field values. Other keys that are not collection fields, such as `status` or `authorId`, are ignored and no longer fail the save.
- Properties a hook does not accept are dropped from a handler's return value. In development, EmDash logs one warning per plugin and hook that names them. Invalid `page:metadata` and `page:fragments` contributions are dropped one by one.
- `content:beforeDelete`, `email:beforeSend`, and `comment:beforeCreate` ignore a return value of the wrong type. Other hooks with a return value fail on one, and the hook's `errorPolicy` decides what happens next.
- The `PageMetadataEvent` and `PageFragmentEvent` types gain the required `page.preview` field. Code that builds these events, such as tests, must set it.

#### What should I do?

If your plugin reads `byline` or `bylines` from an entry in a content hook, add `bylines:read` to its `capabilities`.

If a `content:beforeSave` handler returns `status` to publish an entry, call `ctx.content.publish()` instead. It needs the `content:publish` capability.
