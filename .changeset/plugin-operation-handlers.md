---
"emdash": patch
"@emdash-cms/cloudflare": patch
"@emdash-cms/sandbox-workerd": patch
---

Updates sandboxed plugins so every plugin operation has one implementation, and plugins behave the same on the Cloudflare and workerd runtimes. Plugin content writes now go through the same save path as the admin and REST API on both runtimes.

#### What changes for plugin authors

- `ctx.content.create()` and `ctx.content.update()` accept only the collection's fields and `seo` in `data`, plus `slug` on update. Other keys, including `status`, `authorId` and timestamps, are rejected with a `VALIDATION_ERROR`. To change an entry's status, use `ctx.content.publish()`, `unpublish()` or `schedule()`, which need the `content:publish` capability.
- `ctx.content.update()` and `ctx.content.delete()` report `NOT_FOUND`, `CONFLICT` and `VALIDATION_ERROR` failures with their codes on Cloudflare, as `create()` already did.
- `ctx.content.delete()` accepts an entry's slug as well as its ID.
- The batch operations `createMany()`, `updateMany()` and `deleteMany()` write entries one at a time through the same save path. When an entry fails, the batch stops, and entries written before it stay written.
- `ctx.http.fetch()` on Cloudflare applies the same host allowlist, redirect and private-address checks as the other runtimes, and reports refusals with the same messages.
- Invalid arguments, such as a malformed `orderBy` in `ctx.content.list()`, are rejected with the same message on both runtimes.

#### What should I do?

If a plugin sets `status`, `authorId` or timestamps through `data`, move status changes to the publishing methods and remove the other keys. If a plugin relies on a batch write being all-or-nothing, check the entries it has already written when a batch fails.
