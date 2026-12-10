---
"emdash": patch
"@emdash-cms/cloudflare": patch
"@emdash-cms/sandbox-workerd": patch
---

Updates sandboxed plugins so every plugin operation has one implementation, and plugins behave the same on the Cloudflare and workerd runtimes. Plugin content writes now go through the same save path as the admin and REST API on both runtimes.

#### What changes for plugin authors

- `ctx.content.create()` accepts only the collection's fields and `seo` in `data`. `ctx.content.update()` accepts only the collection's fields, `slug` and `status`, so it rejects `seo` unless the collection has a field named `seo`. Both methods ignore `author_id` and `primary_byline_id`, which the host sets. Other keys, including `status` and `slug` on create, `authorId` and timestamps, are rejected with a `VALIDATION_ERROR`. Previously `update()` ignored system columns such as `created_at`.
- Plugins now need the `content:publish` capability to change an entry's status through `ctx.content.update()`. A string `status` in `data` from a plugin without `content:publish` is refused with `Missing capability: content:publish`, and the entry is not changed. With `content:publish`, a string `status` still sets the entry's status, and a `status` of another type is still ignored. To publish, unpublish or schedule an entry, prefer `ctx.content.publish()`, `unpublish()` or `schedule()`, which also need `content:publish`.
- `ctx.content.update()` and `ctx.content.delete()` take an entry's ID. `update()` reports `NOT_FOUND` and `delete()` returns `false` when no entry has that ID.
- `ctx.content.delete()` runs the `content:beforeDelete` and `content:afterDelete` hooks, as an admin delete does. A `content:beforeDelete` handler that returns `false` stops the delete, and `delete()` fails with `DELETE_BLOCKED`. A delete made from inside a `content:beforeDelete` or `content:afterDelete` handler does not run the delete hooks again.
- `ctx.content.create()` skips the content save hooks only when it is called from inside a `content:beforeSave` or `content:afterSave` handler that the host invoked. The host decides this from its own record of the running invocation, and ignores any origin a plugin sends with the call.
- `ctx.content.update()` replies with the entry's actual `authorId`, `translationGroup`, `liveRevisionId`, `draftRevisionId` and `version`.
- `ctx.content.update()` and `ctx.content.delete()` report `NOT_FOUND`, `CONFLICT` and `VALIDATION_ERROR` failures with their codes on Cloudflare, as `create()` already did.
- `ctx.content.list()` filters by `status`, `locale` and `fieldFilters` in `where` on both runtimes. On Cloudflare, other `where` keys are now ignored.
- `ctx.comments.list()` and `ctx.bylines.list()` reject a `limit` outside 1–100 on Cloudflare, as they already did on workerd.
- Removes `ctx.content.createMany()`, `updateMany()` and `deleteMany()`, which existed only on Node.js and were never part of the typed or documented API. Call `ctx.content.create()`, `update()` and `delete()` for each entry instead.
- `ctx.http.fetch()` on Cloudflare applies the same host allowlist, redirect and private-address checks as the other runtimes, and reports refusals with the same messages. It resolves each hostname through DNS over HTTPS before connecting, which adds two subrequests per request and per redirect, and refuses a host with no public DNS record.
- `ctx.http.fetch()` refuses `*.localhost` hostnames, such as `app.localhost`, on every runtime.
- `ctx.storage` writes on Cloudflare record `created_at` and `updated_at` as ISO 8601 timestamps, as on workerd.
- Invalid arguments, such as a malformed `orderBy` in `ctx.content.list()`, are rejected with the same message on both runtimes. When a call has several invalid arguments, the error names the same one as before, with these exceptions:
  - `ctx.content.create()` with an invalid locale and a non-string `translationOf` reports `translationOf`.
  - A non-string `invocationId` is rejected even when the runtime supplies the invocation, where it was ignored.
  - `ctx.media.delete()` rejects a non-string `invocationId` before deleting anything. Previously it deleted the media, then rejected the argument only for cached images.
- `ctx.comments.list()` and `ctx.comments.count()` on Cloudflare treat options that are not an object, such as `null`, as no options. Previously `null` threw a `TypeError`.
- Every plugin operation declares its arguments. Arguments and option keys an operation does not declare are still ignored, and they no longer reach the host's handlers. In development, the host logs a warning naming the plugin, the operation and the ignored argument, once for each. Production logs no warning.
- `ctx.email.send()` passes on only `to`, `cc`, `replyTo`, `subject`, `text` and `html`. Other keys in the message no longer reach `email:beforeSend` hooks or the email provider.

#### What should I do?

If a plugin sets `status` through `data` in `ctx.content.create()`, create the entry and then publish it with `ctx.content.publish()`. If it sets `status` through `ctx.content.update()`, add `content:publish` to its `capabilities`, or better, call `ctx.content.publish()` or `ctx.content.unpublish()` instead. Remove `authorId` and timestamps from `data`. Set an entry's slug with `ctx.content.update()` after creating it, and address entries by ID in `update()` and `delete()`.
