---
title: Share links for drafts
type: rfc
status: proposed
authors:
  - Noah Pham (@khoinguyenpham04)
champion: Noah Pham (@khoinguyenpham04)
sponsor: Noah Pham (@khoinguyenpham04)
discussions: []
initiative: null
created: 2026-12-17
---

# Share links for drafts

## Summary

Every preview link that the admin or the preview URL endpoint creates becomes a stored **share link**. A new `_emdash_preview_links` table records the entry each link opens, who made it, when it expires, whether it was turned off, and how often it was opened. Anyone who can read drafts sees an entry's links in a **Share draft** dialog and can create a labelled link with its own lifetime. A link's creator, or an Editor or Administrator, can copy, extend, or turn it off. Administrators set the default and maximum lifetime in **Settings** > **Preview links**, which also lists every active link on the site.

A link stops working when it expires, when someone turns it off, or when its creator is disabled, deleted, or loses draft access. A browser that opens a link that has expired or was turned off gets an HTTP `410` page that says so, instead of the published page.

Because links can now be turned off, the admin's **Preview** button makes 7-day links instead of 1-hour ones, The maximum lifetime stays 7 days by default, and administrators can raise it to 14 or 30 days in **Settings** > **Preview links**.

## Problem and user case

Preview links are signed tokens with no database record. The admin's **Preview** button asks for a 1-hour link, and the preview URL endpoint caps `expiresIn` at 7 days ([#5092](https://github.com/emdash-cms/emdash/pull/5092)). Because nothing records a link:

- Nobody can list the links for an entry, see when one expires, or see whether anyone opened it.
- Nobody can turn off one link. Rotating the preview secret ends every link on the site and needs a redeploy.
- The lifetime can only be changed in code. Sites write middleware that adds `expiresIn` to the admin's request.
- An expired link silently renders the published page, or a 404 when the entry was never published. Nothing tells the viewer that the link expired.

The last point produced a real bug report on a production site. An editor sent a preview link to a stakeholder, who opened it the next day, saw the old published page, and reported the page as broken. The site had never changed the 1-hour default.

A second site sets `expiresIn: "336h"` (two weeks) in middleware. Since #5092 the endpoint answers `400` to that value, and the admin then opened the public URL with no token. After an upgrade, every preview from that site would have shown the published page without warning.

The 7-day cap exists because "a preview token names no user and cannot be revoked on its own, so its lifetime is the only bound on the draft access it grants" (#5092). Other CMSs follow the same rule. Products whose links can't be revoked keep them short and fixed: Statamic 1 hour, Craft 1 day, Shopify 2 days. Products with long-lived links let editors revoke them: Drupal's Preview Link module, Kentico, Directus, Sanity, and Public Post Preview 4, which is moving from stateless to stored tokens for this reason. Kentico, Drupal and Contentstack default to 7 days, and Kentico, Drupal and Public Post Preview set the default in an admin screen.

## Example

An editor working on a draft selects **Share** in the editor bar. The **Share draft** dialog says "Anyone with a link can see the latest saved draft." They type "Legal review" into the "Who’s it for? (optional)" field, keep **7 days** in the lifetime select, and select **Create link**. The link's URL, which its **Copy** button puts on the clipboard, looks like this:

```text
https://example.com/posts/launch?_preview=pl_01JFQ8Z6V3N4T2X9M7K5R1C8DW.cG9zdHM6MDFKRjhBQjJDRDNFNEY1RzZIN0o4SzlNME4.<signature>
```

The dialog's table lists the link with "in 7 days" under **Expires** and `0` under **Views**. When the reviewer opens it, **Views** shows `1`, and hovering the number shows when it was last opened.

A few days later the review is done. The editor opens the link's **…** menu and selects **Turn off**. The reviewer's next visit gets a page with the site's title, "This preview link was turned off", and "Ask the person who shared it for a new link.", served with status `410`.

An administrator who wants new links to last one day opens **Settings** > **Preview links** and sets **Default** to **1 day**. The **Preview** button then makes 1-day links, and the dialog preselects **1 day**. Anyone creating a link in the dialog can still pick a longer lifetime, up to **Maximum**, which an administrator can raise to 30 days for long reviews.

## Goals

- Every link that the admin, the preview URL endpoint, or the share links API creates can be listed and turned off: one at a time, for an entry, or for the whole site.
- Anyone who can read drafts sees when each of an entry's links expires and whether anyone opened it.
- Administrators set the default and maximum lifetime without code.
- A link stops working as soon as EmDash records that its creator can no longer read drafts.
- A browser that opens an expired or turned-off link is told so. A forged or malformed `_preview` value still changes nothing.
- The token is never stored, and rotating the preview secret still ends every link.
- Logged-out requests without `_preview` make no new queries.
- Existing preview URLs, the public preview helpers, and middleware that sets `expiresIn` keep working.

## Non-goals

- Passwords, view limits, or links that end when the entry is published.
- Links that open anything other than one entry's draft.
- Changing tokens from `getPreviewUrl()` or `generatePreviewToken()`. They stay stateless and can't be listed or turned off.
- A scheduled cleanup job. Old rows are pruned when a link is created.
- Notifying anyone when a link is opened.

## Detailed design

### Token

A share link's `_preview` value is:

```text
pl_<id>.<base64url(contentId)>.<base64url(HMAC-SHA256(previewSecret, "preview-link:" + id + ":" + contentId))>
```

- `id` is the row's ULID.
- `contentId` is `collection:entryId`, the same value as the `cid` in a `generatePreviewToken()` payload.
- `previewSecret` is the existing preview secret from `resolveSecretsCached()`.

The token is derived from the row and the secret, and the database stores neither the token nor a hash of it. EmDash can rebuild the URL from the row at any time, so **Copy** works for any link the caller may manage. The rebuilt URL uses the entry's current path, so after a slug change, or for a link first created with a `pathPattern`, it can differ from the URL first handed out. Rotating the preview secret ends every share link, as it ends other preview tokens.

A token from `generatePreviewToken()` is base64url JSON and starts with `eyJ`, so it never starts with `pl_`. The share-link signature covers a message that starts with `preview-link:`, so it can't be replayed as a legacy signature or the reverse.

### Resolving a token

`resolvePreviewLink(db, token, secret, now)` in `preview/links.ts` replaces the middleware's `verifyPreview()` and returns one of four outcomes:

| Outcome   | When                                                                                                                                   | Result                                                      |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| `valid`   | A share link passes every check below, or a legacy token verifies                                                                      | The page renders the entry's draft, as today                |
| `expired` | A share link's signature verifies but it has expired or its row was deleted, or a legacy token's signature verifies but it has expired | `410` page for a document request                           |
| `revoked` | The link was turned off, or its creator is deleted, disabled, or can't read drafts                                                     | `410` page for a document request                           |
| `invalid` | A malformed token, a bad signature, or a row whose entry doesn't match the signed `contentId`                                          | Treated as if the request had no `_preview` value, as today |

The checks run in this order:

1. A value without the `pl_` prefix goes to `verifyPreviewToken()`, which checks the signature before the expiry. A valid token is `valid`, a verified but expired token is `expired`, and anything else is `invalid`. This makes no database read.
2. A share link's three parts must parse, the id must be a ULID, the content id must contain `:`, and `crypto.subtle.verify` must accept the signature. Otherwise the token is `invalid`, with no database read.
3. One query reads the row by primary key, joined to its creator in `users`.
4. A missing row is `valid` when the ULID's timestamp is less than two minutes old, and `expired` otherwise. With D1 Sessions, a read replica may not have the row of a link created moments ago.
5. A row whose `collection` and `entry_id` differ from the signed content id is `invalid`.
6. A row with `revoked_at` set, or whose creator is missing, disabled, or below the role that holds `content:read_drafts`, is `revoked`.
7. A row whose `expires_at` isn't after now is `expired`.
8. Anything else is `valid`.

A failed lookup is logged with the `[preview-links]` prefix and treated as `invalid`, so the visitor gets the published page. A missing table, before the migration runs, is treated as a missing row.

### Middleware

In `astro/middleware/request-context.ts`:

- A request without `_preview` runs nothing new.
- `valid` grants draft access to the target entry, exactly as a verified token does today. For a share link, an `after()` task then increments `view_count` and sets `last_viewed_at` when all of these hold: the request is a document `GET`, it isn't a prefetch (`Sec-Purpose`, or `Purpose` when `Sec-Purpose` is absent, contains `prefetch` or `prerender`), and the visitor isn't signed in with `content:read_drafts`. Legacy tokens have no row, so their views aren't counted. A failed write is logged and doesn't affect the response.
- `expired` or `revoked` on a document request returns the `410` page. A document request is a `GET` or `HEAD` whose `Sec-Fetch-Dest` is `document` or, without that header, whose `Accept` includes `text/html`.
- `expired` or `revoked` on any other request, and every `invalid` outcome, continue as if `_preview` were absent.
- Every request that carries `_preview` opts out of the route cache, as today. Responses that serve a draft, and the `410` page, are `Cache-Control: private, no-store`. A published page served for an `invalid` value, or for an expired or turned-off link on a non-document request, keeps its own headers, as today.

### The 410 page

`renderPreviewLinkPage()` in `preview/expired-page.ts` returns self-contained HTML with inline CSS and no external requests:

- Status `410` with `Content-Type: text/html; charset=utf-8`, `Cache-Control: private, no-store`, and `X-Robots-Tag: noindex`.
- The site title, when one is set, and an isometric illustration: an EmDash-branded tile under a card that shows a `?_preview=pl_…` URL. The card's badge shows a clock on the expired page and a no-entry sign on the turned-off page.
- The heading "This preview link has expired" or "This preview link was turned off", followed by "Ask the person who shared it for a new link."
- For a signed-in visitor with `content:read_drafts`, an **Open in EmDash** button that opens the entry in the admin.
- Light and dark colors through `color-scheme: light dark`, and the locale's text direction.

The strings have stable message ids: `previewLinkPage.expired`, `previewLinkPage.revoked`, `previewLinkPage.askForNewLink`, and `previewLinkPage.openInAdmin`. `loadPreviewLinkPageLabels()` in `@emdash-cms/admin/locales/server` loads them for the request's locale, through the same server catalog loader as the visual editing toolbar. Every dynamic value on the page is HTML-escaped.

### Data model

Migration `103_preview_links` creates `_emdash_preview_links`:

| Column           | Type    | Notes                                                                  |
| ---------------- | ------- | ---------------------------------------------------------------------- |
| `id`             | text    | Primary key; a ULID that is part of the token                          |
| `collection`     | text    | Not null                                                               |
| `entry_id`       | text    | Not null; the per-locale row id                                        |
| `label`          | text    | `null` when the link has no label; the API accepts up to 80 characters |
| `created_by`     | text    | Not null; no foreign key                                               |
| `created_at`     | text    | Not null; ISO timestamp                                                |
| `expires_at`     | text    | Not null; ISO timestamp                                                |
| `revoked_at`     | text    | Set when the link is turned off                                        |
| `revoked_by`     | text    | Who turned it off                                                      |
| `last_viewed_at` | text    | When it was last opened                                                |
| `view_count`     | integer | Not null, default `0`                                                  |

Indexes: `idx__emdash_preview_links_entry` on `(collection, entry_id)`, `idx__emdash_preview_links_created_by` on `created_by`, and `idx__emdash_preview_links_expires_at` on `expires_at`.

`created_by` has no foreign key. Deleting a user leaves the row, so the link resolves as `revoked` instead of as a missing row, which a link under two minutes old would be trusted as. Every statement uses `ifNotExists`, so `up()` can restart after any of them on D1.

Snapshots exclude the table (`EXCLUDED_PREFIXES` in `api/handlers/snapshot.ts`), and site transfer marks it non-portable as `"auth"` (`transfer/format/columns.ts`). Links depend on the source site's preview secret and users.

**Cleanup.** Each time a link is created, an `after()` task deletes up to 1,000 rows that expired or were turned off more than 30 days earlier, in batches sized for D1's bind limit. A link whose row was deleted still resolves as `expired`, because its signature verifies.

### Settings

The option `emdash:preview_links` holds `{ defaultLifetime, maxLifetime }` in seconds. It isn't a `site:` setting, so it stays out of `getSiteSettings()` and snapshots.

- Both values come from one list: 1 hour, 1 day, 7 days, 14 days, and 30 days. `defaultLifetime` can't exceed `maxLifetime`.
- The defaults are 7 days for both `defaultLifetime` and `maxLifetime`, so out of the box no link lasts longer than the 7-day cap from #5092. Administrators can raise `maxLifetime` to 14 or 30 days.
- A missing or invalid stored value falls back to the defaults.
- Changing either value doesn't change the expiry of existing links.

### Lifetimes

`expiresIn` is a positive whole number of seconds, or a string such as `"1h"`, `"7d"`, or `"2w"` (units `s`, `m`, `h`, `d`, and `w`). Without `expiresIn`, a link lasts `defaultLifetime`. A value that doesn't parse, or that exceeds `maxLifetime`, returns `400 VALIDATION_ERROR` with a message that names the current maximum, for example `expiresIn must be a duration such as "1h" or a whole number of seconds, up to 7 days`. Because `maxLifetime` can't exceed 30 days, no link expires more than 30 days after it was created or last extended. Its creator or an Editor or Administrator can extend it again, so the limit applies to each period, not to the link's total life.

### Permissions

This adds no permission strings.

- **Create a link and list an entry's links:** `content:read_drafts`. An API token needs the `content:read` scope for both, and to create a link also `content:write`, which the auth middleware requires for every write. The caller can already read the draft, so seeing its links exposes nothing new about the draft.
- **Copy, extend, or turn off one link:** the link's creator, or a user with `content:edit_any`. For anyone else, an entry's list returns the link with `url: null` and `canManage: false`. An API token needs `content:read` to extend a link, because a longer link is more draft access. Turning a link off needs only `content:write`.
- **Turn off all of an entry's links:** `requireOwnerPerm(user, entry.authorId, "content:edit_own", "content:edit_any")`. That is the entry's author with the Author role or above, or an Editor or Administrator. Like every entry route, it also needs `content:read_drafts`.
- **List and turn off every link on the site:** `settings:manage`.
- **Read the lifetime settings:** `settings:read`. An entry's list also returns them to anyone who can read drafts. **Change them:** `settings:manage`.

API token scope rules in `astro/middleware/auth.ts`, placed so the first match wins:

| Path prefix                         | Method | Scope             |
| ----------------------------------- | ------ | ----------------- |
| `/_emdash/api/preview-links/revoke` | Write  | `settings:manage` |
| `/_emdash/api/preview-links`        | `GET`  | `settings:read`   |
| `/_emdash/api/preview-links`        | Write  | `content:write`   |

The entry routes fall under the existing `/_emdash/api/content` rules, and the settings routes under the existing `/_emdash/api/settings` rules.

### Losing draft access

A link resolves as `revoked` whenever its creator is deleted, disabled, or below `content:read_drafts`, whatever its row says. These paths also set `revoked_at` on every active link the user created, so restoring the account doesn't bring the links back:

- `POST /_emdash/api/admin/users/{id}/disable`, in the same transaction as the disable.
- `PUT /_emdash/api/admin/users/{id}` when the new role can't read drafts, in the same transaction as the role change.
- External auth, when it syncs a changed role that can't read drafts. A failure is logged and doesn't block the request, and the creator check still stops the links. With external auth and `syncRoles: true` (off by default), a role lowered in the identity provider reaches EmDash at the user's next authenticated request. Otherwise, and for a user removed from the provider, the links keep working until an administrator disables or demotes the user in EmDash, or they expire.

### API

All routes start with `/_emdash/api`. They return `ApiResult` bodies through the shared helpers, require the `X-EmDash-Request` header on session-authenticated writes, and validate bodies with Zod. Handlers live in `api/handlers/preview-links.ts`.

| Route                                                    | Body                               | Response                                               |
| -------------------------------------------------------- | ---------------------------------- | ------------------------------------------------------ |
| `GET /content/{collection}/{id}/preview-links`           |                                    | `{ items: PreviewLinkItem[], settings }`               |
| `POST /content/{collection}/{id}/preview-links`          | `{ label?, expiresIn? }`           | `201 { link: PreviewLinkItem }`                        |
| `POST /content/{collection}/{id}/preview-links/revoke`   |                                    | `{ count }`                                            |
| `PATCH /preview-links/{linkId}`                          | `{ expiresIn? }`                   | `{ id, expiresAt }`                                    |
| `DELETE /preview-links/{linkId}`                         |                                    | `{ id }`                                               |
| `GET /preview-links?cursor=&limit=`                      |                                    | `{ items: PreviewLinkSiteItem[], nextCursor?, total }` |
| `POST /preview-links/revoke`                             |                                    | `{ count }`                                            |
| `GET /settings/preview-links`                            |                                    | `{ defaultLifetime, maxLifetime }`                     |
| `PUT /settings/preview-links`                            | `{ defaultLifetime, maxLifetime }` | `{ defaultLifetime, maxLifetime }`                     |
| `POST /content/{collection}/{id}/preview-url` (existing) | `{ expiresIn?, pathPattern? }`     | `{ url, expiresAt, id }`                               |

`PreviewLinkItem` is `{ id, label, createdBy: { id, name }, createdAt, expiresAt, lastViewedAt, viewCount, url, canManage }`. Its `url` is absolute on the site origin, and is `null` unless `canManage` is true. `PreviewLinkSiteItem` drops `url` and adds `entry: { collection, collectionLabel, id, title }`. `expiresAt` is an ISO timestamp in `PreviewLinkItem` and the `PATCH` response, and a Unix timestamp in seconds in the preview URL response, as before.

- **Lists** return active links only: not turned off, not expired, and made by a creator who exists, is enabled, and can read drafts. An entry's list returns its 100 newest links. The site list pages by id, newest first, with the standard cursor, a default limit of 50, and a maximum of 100. It reads the collections once, then entry titles per collection on the page, in batches. Links on an entry that was trashed or deleted stay listed and active until they expire or someone turns them off; opening one renders the site's normal not-found result.
- **Create** trims the label and stores an empty one as `null`. Link URLs use the preview URL endpoint's path resolution, now shared in `api/preview-paths.ts`, including `EMDASH_PREVIEW_PATH_PATTERN`.
- **Extend** sets the expiry to the requested lifetime from now, or the default lifetime when the body omits it, and never earlier than the current expiry. The update also requires the link not to be turned off or expired, so extending a link that expired or was turned off returns `400 INVALID_STATE` instead of bringing it back.
- **Turn off** sets `revoked_at` and `revoked_by`. Turning off a link that is already off succeeds.
- **The preview URL endpoint** keeps its request and its site-relative `url`, and adds `id` to the response. It returns the newest of the caller's unlabelled links for the entry that isn't turned off, has more than half the requested lifetime left, and expires no more than a minute after a new link would. This includes unlabelled links made in the Share dialog. Otherwise it creates a link. Pressing **Preview** repeatedly reuses one link instead of adding a row each time.
- **Errors:**
  - `400 VALIDATION_ERROR` for a bad body or lifetime, `400 INVALID_JSON` for a body that isn't JSON, `400 INVALID_CURSOR` for a bad site list cursor, and `400 INVALID_STATE` when extending a link that expired or was turned off.
  - `401 NOT_AUTHENTICATED` without a session or token, `401 INVALID_TOKEN` for an invalid API token, `403 CSRF_REJECTED` for a session write without `X-EmDash-Request`, `403 FORBIDDEN` without the permission or when the caller may not manage the link, and `403 INSUFFICIENT_SCOPE` for an API token without the scope.
  - `404 NOT_FOUND` for an unknown link, or an unknown entry in an existing collection. An unknown collection gives `500 CONTENT_GET_ERROR`, as other content routes do.
  - `500 NOT_CONFIGURED` before EmDash is initialized, and `500 PREVIEW_LINK_ERROR` for an unexpected failure, which is logged with the `[preview-links]` prefix.

### Admin

All strings go through Lingui, layout uses logical Tailwind classes, user-entered text renders inside `<bdi>`, and both screens use Kumo components and the shared `DataTable`.

**Editor bar.** A **Share** button sits next to **Preview** for saved entries in collections that support preview. When the editor bar is narrow, it shows only its icon.

**Share draft dialog.** `ShareLinksDialog` is a Kumo `LayerDialog`:

- The description reads "Anyone with a link can see the latest saved draft."
- A create row has a text input (placeholder "Who’s it for? (optional)", accessible name "Who the link is for"), a lifetime select (accessible name "Expires after") that offers only lifetimes up to the site maximum and preselects the default, and **Create link**. EmDash then tries to copy the new link. The copy runs after the list refreshes, so a browser that requires a recent click may refuse it, and the link's **Copy** button is the fallback.
- A **Links** heading shows the number of links. **Turn off all** appears when the caller may turn off the entry's links and there is more than one link, or a link they can't manage themselves. A single link they can manage is turned off from its own menu.
- A table has **Link**, **Expires**, and **Views** columns. A link shows its label, or "Preview link" when it has none, and "by {name}" when someone else made it. Hovering the view count shows when the link was last opened. On narrow screens, the expiry and views fold under the link.
- A link the caller may manage has **Copy** and a **…** menu with **Extend** and **Turn off**. Turning a link off asks for confirmation.
- Extending reports "Link extended" with the new expiry, or "Link unchanged" when the link already expires later than the default lifetime from now.
- With no links, the table says "No links yet".

**Preview button.** **Preview** opens the caller's share link from the preview URL endpoint. When the endpoint fails, the editor shows "Couldn’t open the preview" with the server's message, instead of opening the published page. The calendar's entry panel does the same.

**Settings** > **Preview links** is for administrators. Its description reads "Let people without an account see a draft."

- **Link lifetime** has **Default** ("For new links") and **Maximum** ("Longest anyone can pick"). Choosing a value saves it. **Default** offers only values up to **Maximum**, and lowering **Maximum** below the default lowers the default with it.
- **Active links** shows the count, **Turn off all** when there is more than one link, and a table with **Draft**, **Label**, **Created by**, **Expires**, and **Views** columns. **Draft** links to the entry in the editor. Each row the caller may manage has a **…** menu with **Extend** and **Turn off**. **Load more** fetches the next page. On narrow screens, the **Created by** and **Views** columns hide, and the label and expiry fold under the draft title.

**API client.** `@emdash-cms/admin` adds the share link functions in `lib/api/preview-links.ts`, and `requestPreviewUrl()`, which throws on failure and returns `null` when the server responds `NOT_CONFIGURED`. `getPreviewUrl()` keeps its contract and returns `null` on any failure.

## Compatibility and migration

This is a minor release for `emdash` and `@emdash-cms/admin`. It adds features and changes two defaults, which the changeset calls out.

- **Existing preview URLs** keep working until they expire. A browser that opens an expired one now gets the `410` page instead of the published page.
- **`getPreviewUrl()`, `generatePreviewToken()`, and `verifyPreviewToken()`** in `emdash` are unchanged. `verifyPreviewToken()` doesn't check share links and reports a `pl_` value as `malformed`. Site code that verified a URL from the admin's **Preview** button should use the `isPreview` value that `getEmDashEntry()` returns. Code running outside EmDash's middleware, such as a separate Worker, can't check share links.
- **Changed default: the Preview button** makes 7-day links instead of 1-hour ones. Administrators who want 1-hour links set **Default** to 1 hour.
- **Changed default: the preview URL endpoint** returns a stored link and adds `id` to its response. Without `expiresIn`, the link lasts the site default instead of 1 hour. `expiresIn` accepts up to the site maximum: 7 days, as before, until an administrator raises it to 14 or 30 days. Middleware that asks for longer, such as `"336h"`, works once **Maximum** allows it.
- **`getPreviewUrl()` in `@emdash-cms/admin`** still returns `null` on failure.
- **Migration.** `103_preview_links` only creates a table and its indexes, so code from before the migration is unaffected by it.
- **Rollback.** After a downgrade, the table is unused. Share links stop working, because older code reads a `pl_` value as malformed and renders the published page. Tokens from the helpers keep working.

## Security and privacy

- **Draft scope.** A share link grants exactly what a verified preview token grants today: the draft of one entry, through the existing preview path in `query.ts`.
- **Who can make links.** Only users who can read drafts. A link dies with its creator's draft access, so a user's links stop working as soon as EmDash disables or demotes them. With external auth and `syncRoles: true` (off by default), a role lowered in the identity provider reaches EmDash at the user's next authenticated request. Otherwise, and for a user removed from the provider, the links keep working until an administrator disables or demotes the user in EmDash, or they expire.
- **Forgery.** The HMAC is checked, in constant time, before any database read, so guessing tokens costs no queries. A row must also match the signed entry.
- **Stored data.** The table stores no token. Unless `EMDASH_PREVIEW_SECRET` is set in the environment, the preview secret lives in the same database's `options` table, so a copy of the database can produce working links. The docs tell operators to rotate the preview secret after a database leak.
- **Longer lifetimes.** The maximum stays 7 days by default, as #5092 set it. Administrators can raise it to 14 or 30 days: links can now be turned off one at a time, per entry, or site-wide, and they die with their creator's access, which answers the reasons for the cap in #5092. Administrators can also lower it to 1 hour. Extending a link starts a new period of at most the maximum, so a link that someone keeps extending has no total limit.
- **URL exposure.** Only a link's creator and users with `content:edit_any` get its URL from the API. Other users with draft access see that the link exists, with its label, creator, expiry, and views. The site-wide list never includes URLs.
- **Caching and indexing.** The `410` page is `private, no-store` and `noindex`. Every response to a request with `_preview` opts out of the route cache, as today.
- **Escaping.** Labels render as text in the admin. The `410` page shows no label, and escapes the site title and every other dynamic value.
- **View counts** record a count and a timestamp, not IP addresses or user agents. Visits from signed-in team members and prefetches aren't counted.
- **Referrer.** No `Referrer-Policy` is added. The browser default, `strict-origin-when-cross-origin`, already keeps the query string out of cross-origin `Referer` headers.

## Performance

- **Logged-out hot path.** A request without `_preview` runs no new code and makes no new queries. The query-count snapshots don't change.
- **Preview requests.** A request with a valid share link makes one query: a primary-key lookup joined to `users` by primary key. A valid legacy token or a forged value makes none. The `410` page also reads the site title, so a browser opening an expired legacy token makes one query, and one opening an expired or turned-off share link makes two. The view count is written in `after()`, once the response is sent.
- **Admin.** Listing an entry's links reads the links and the settings in parallel. The site list makes one count, one page query, one query for the collections, and title queries per collection on the page, in batches.
- **Storage.** Rows are deleted 30 days after they end, up to 1,000 each time a link is created.

## Failure handling

- A failed link lookup renders the published page and logs `[preview-links] link lookup failed`.
- A failed view-count write or cleanup is logged and doesn't affect the response.
- On D1 with Sessions, a link created moments ago resolves as `valid` for up to two minutes on a replica that hasn't seen its row. A link turned off moments ago may still open on a lagging replica.
- If external auth fails to turn off a demoted user's links, the request continues and the creator check still stops the links.
- Extending a link that ends at that moment returns `INVALID_STATE` instead of bringing it back.

## Verification

- **Integration on every dialect** (`tests/integration/preview/share-links.test.ts`): running the migration again after it completed; create, reuse, extend, turn off, turn off per entry and site-wide; cleanup; creator deletion, disabling, and demotion; settings validation, and lifetime validation against the settings; resolving a forged signature, a missing row under and over two minutes old, and a valid legacy token.
- **Routes** (`preview-links-routes.test.ts`, `preview-url-route.test.ts`): permissions for each role, ownership, token scopes, turning off a user's links when they are disabled or demoted and keeping them off after the user is enabled again, who may read and change the settings, a lowered maximum, the 7-day default maximum, a raised maximum, the 30-day limit, reuse, and the response shape.
- **Middleware** (`request-context-share-links.test.ts`): `valid` renders the draft and counts a document view; team members' visits aren't counted; a turned-off link returns the `410` page for a document and the published page for other requests; an expired legacy token returns the `410` page, with **Open in EmDash** for a team member; a malformed token returns the published page.
- **Token scopes** (`preview-links-token-scope.test.ts`) and external auth role sync (`external-auth-provider-role.test.ts`).
- **Admin** (`ShareLinksDialog.test.tsx`, `PreviewLinkSettings.test.tsx`, `ContentEditor.test.tsx`): listing, creating, copying, extending, turning off, when **Turn off all** appears, and the Preview error path.
- **Manual:** both admin screens and the `410` page in light and dark mode, in Arabic, at phone width, and with worst-case data: long, unbroken, and right-to-left labels, long names, and large view counts.

## Rollout and implementation

One implementation pull request, [#5574](https://github.com/emdash-cms/emdash/pull/5574), with a minor changeset for `emdash` and `@emdash-cms/admin`, and docs updates to `guides/preview.mdx` and `deployment/secrets.mdx`. There is no feature flag. The changeset calls out the changed defaults, and **Settings** > **Preview links** restores 1-hour links.

## Alternatives

- **Keep stateless tokens and only fix the silent failures.** An expiry page and an error toast end the confusion, but links still can't be listed or revoked, so the lifetime must stay short and sites keep their middleware.
- **A site-wide default under the 7-day cap, without stored links.** This removes the middleware, but links stay unrevocable, and two-week reviews still don't fit.
- **A revocation counter signed into every token.** A number stored next to the secret could end all links at once with no extra query, but it can't end one link, list links, or count views.
- **Store a hash of the token**, as Public Post Preview 4 does. It protects against a database leak only when the secret isn't in the same database, and it prevents rebuilding the URL for **Copy**.
- **Remove the cap.** A leaked link would expose drafts with no time limit.

## Drawbacks

- A preview request with a share link costs one query, where a stateless token costs none.
- A new table, a settings option, nine new endpoints in six route files, and two admin screens to maintain.
- Links on a trashed or deleted entry stay active until they expire or someone turns them off.
- Admin-made links last longer by default, so a forwarded link stays useful for longer unless someone turns it off.
- `verifyPreviewToken()` can't check share links outside the middleware.

## Open questions

- No Ideas Discussion exists yet. One should be opened before this RFC leaves draft.
- Letting administrators raise the maximum above 7 days needs support from the Maintainer who set the 7-day cap in #5092.
- The pending [read-only mode RFC](https://github.com/emdash-cms/emdash/pull/5079) keeps `POST /content/{collection}/{id}/preview-url` available during a freeze because it "Signs a preview URL". With this RFC, that route can insert a row, and the share links routes add writes of their own. `_emdash_preview_links` is classified `auth`, so #5079's triggers don't guard it. Only its request fence and allowlist decide which share-link routes a freeze allows. View counts, cleanup and the revocations on disable and role sync keep writing without an exemption, and `PUT /settings/preview-links` stays frozen like other settings. Whichever proposal is accepted second should say which share-link routes a freeze allows. A reasonable split: keep **Preview** working, allow turning links off as an access removal, refuse creating and extending links from the dialog and the API, and let view counts and cleanup continue as bookkeeping that reads cause.
