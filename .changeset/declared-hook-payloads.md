---
"emdash": minor
---

Adds a declared contract for every plugin hook. Native and sandboxed plugins receive the same event: the fields documented for the hook, filtered by the capabilities the plugin declares. EmDash reads each handler's return value against the shape the hook accepts.

- A content entry's `byline` and `bylines` in content hook events need the `bylines:read` capability. Entry IDs, revision IDs, other entry metadata, and `actor` are delivered as before.
- `page:metadata` and `page:fragments` events gain `page.preview`, which is `true` when the page renders a draft through a preview link. `page.url` keeps its query string. The `_preview` parameter keeps its name and loses its value.
- `content:beforeSave` applies a returned string `slug` along with the field values. Other keys that are not collection fields, such as `status` or `authorId`, are ignored and no longer fail the save.
- Properties a hook does not accept are dropped from a handler's return value. In development, EmDash logs one warning per plugin and hook that names them. A return value of the wrong type fails the hook, and the hook's `errorPolicy` decides what happens next. Invalid `page:metadata` and `page:fragments` contributions are dropped individually.
- `PageMetadataEvent`, `PageFragmentEvent`, and the other exported hook event types are derived from the hook declarations.

#### What should I do?

If your plugin reads `byline` or `bylines` from an entry in a content hook, add `bylines:read` to its `capabilities`.

If a `content:beforeSave` handler returns `status` to publish an entry, call `ctx.content.publish()` instead. It needs the `content:publish` capability.
