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

Every preview link created by the admin or the preview URL endpoint becomes a stored **share link** in a new `_emdash_preview_links` table. Each row tracks the entry the link opens, who created it, when it expires, whether it was turned off, and how many times it was opened. Anyone who can read drafts can view an entry's active links in a **Share draft** dialog and create labelled links with custom lifetimes. The link's creator, or an Editor or Administrator, can copy, extend, or turn it off.

A link stops working when it expires, when someone turns it off, or when its creator is deleted, disabled, or loses draft access. Opening an expired or turned-off link in a browser returns an HTTP `410` page explaining why it no longer works, instead of showing the published page.

Because individual links can be turned off, the admin's **Preview** button switches from 1-hour links to 7-day links by default. Administrators can change the default lifetime, raise the maximum from 7 days to 14 or 30 days, and view or turn off any active link on the site in **Settings** > **Preview links**.

## Problem and user case

Today, preview links are stateless signed tokens with no database record. The admin's **Preview** button requests a 1-hour link, and the preview URL endpoint caps `expiresIn` at 7 days ([#5092](https://github.com/emdash-cms/emdash/pull/5092)). Because nothing tracks issued links, teams run into four problems:

- Nobody can list the links for an entry, check when one expires, or see whether anyone opened it.
- Nobody can turn off a single link. Ending access early means rotating the preview secret and redeploying, which breaks every link on the site at once.
- Changing the lifetime requires code. Sites that need longer reviews write custom middleware to inject `expiresIn` into the admin's preview request.
- Expired links fail silently. Visitors see the published page, or a 404 when the entry has never been published, with nothing telling them the link expired.

On one production site that left the 1-hour default in place, an editor sent a preview link to a stakeholder, who opened it the next day, saw the old published page, and reported the page as broken. On a second site, custom middleware sent `expiresIn: "336h"` (two weeks). Once #5092 capped lifetimes at 7 days, the endpoint began returning `400`, and the admin fell back to opening the public URL with no preview token. Upgrading would have caused every preview on that site to show the published page without warning.

The 7-day cap in #5092 exists because "a preview token names no user and cannot be revoked on its own, so its lifetime is the only bound on the draft access it grants". Other CMSs draw the same line. Products without per-link revocation keep lifetimes short and fixed: Statamic uses 1 hour, Craft uses 1 day, and Shopify uses 2 days. Products that support longer reviews store links so editors can revoke them: Drupal's Preview Link module, Kentico, Directus, Sanity, and Public Post Preview 4 (which is moving from stateless to stored tokens for this reason). Kentico, Drupal, and Contentstack default to 7 days, and Kentico, Drupal, and Public Post Preview let administrators configure the default in the admin.

## Example

An editor working on a draft selects **Share** in the editor bar to open the **Share draft** dialog. They enter "Legal review" into the optional label field, leave the lifetime at **7 days**, and select **Create link**. EmDash tries to copy the URL to the clipboard, and the row keeps a **Copy** button too:

```text
https://example.com/posts/launch?_preview=pl_01JFQ8Z6V3N4T2X9M7K5R1C8DW.cG9zdHM6MDFKRjhBQjJDRDNFNEY1RzZIN0o4SzlNME4.<signature>
```

The dialog's table lists the link with "in 7 days" under **Expires** and `0` under **Views**. Once the reviewer opens it, **Views** updates to `1`, and hovering the count shows when it was last opened.

A few days later, when the review is done, the editor opens the link's **…** menu and selects **Turn off**. The reviewer's next visit returns an HTTP `410` page showing the site title, "This preview link was turned off", and "Ask the person who shared it for a new link."

An administrator who wants shorter links opens **Settings** > **Preview links** and sets **Default** to **1 day**. Both the **Preview** button and the **Share draft** dialog then default to 1 day. Editors can still pick a longer lifetime per link up to **Maximum**, which starts at 7 days and can be raised to 14 or 30 days for longer reviews.

## Goals

- List and turn off any link created by the admin, the preview URL endpoint, or the share links API: one at a time, for an entry, or across the whole site.
- Let anyone with draft access see when an entry's links expire and whether they have been opened.
- Let administrators configure default and maximum lifetimes without writing code.
- Stop a link from working as soon as EmDash records that its creator is deleted, disabled, or loses `content:read_drafts`.
- Tell browser visitors when a link has expired or been turned off, while continuing to ignore forged or malformed `_preview` values.
- Never store tokens in the database, and keep preview-secret rotation able to end every link at once.
- Add no queries to logged-out requests without `_preview`.
- Keep existing preview URLs, the public preview helpers, and middleware that sets `expiresIn` working.

## Non-goals

- Passwords, view limits, or links that end automatically when the entry is published.
- Links that grant access to anything other than a single entry's draft.
- Changing tokens from `getPreviewUrl()` or `generatePreviewToken()`. Those stay stateless and can't be listed or turned off.
- Scheduled cleanup jobs. Old rows are pruned lazily when new links are created.
- Notifications when a link is opened.

## Detailed design

### Token

A share link carries a `_preview` token with three dot-separated parts:

```text
pl_<id>.<base64url(contentId)>.<base64url(HMAC-SHA256(previewSecret, "preview-link:" + id + ":" + contentId))>
```

`id` is the row's ULID, `contentId` is `collection:entryId` (matching `cid` in `generatePreviewToken()`), and `previewSecret` is the existing preview secret from `resolveSecretsCached()`.

Because the token is derived directly from the row and the secret, the database stores neither the token nor a hash of it. EmDash can rebuild the URL on demand whenever a caller who can manage the link copies it, and rotating the preview secret immediately invalidates every share link along with stateless preview tokens. Rebuilt URLs use the entry's current path, so a copied URL can differ from the original one if the entry's slug changed or if the link was first created with a `pathPattern`.

The two token formats can't collide or be replayed across each other. Legacy tokens from `generatePreviewToken()` are base64url JSON starting with `eyJ`, so they never start with `pl_`, and signing the `preview-link:` prefix prevents a signature from one format from verifying as the other.

### Resolving a token

`resolvePreviewLink(db, token, secret, now)` in `preview/links.ts` replaces the middleware's `verifyPreview()` and classifies any `_preview` value into one of four outcomes:

| Outcome   | When                                                                                                            | Result                                                      |
| --------- | --------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| `valid`   | A share link passes every check below, or a legacy token verifies                                               | Renders the entry's draft, as today                         |
| `expired` | A share link's signature verifies but it expired or its row was deleted, or a verified legacy token has expired | Serves the `410` page on document requests                  |
| `revoked` | The link was turned off, or its creator is deleted, disabled, or lacks `content:read_drafts`                    | Serves the `410` page on document requests                  |
| `invalid` | A malformed token, a bad signature, or a row whose entry doesn't match the signed `contentId`                   | Ignores `_preview` and serves the normal response, as today |

Checks run in order so malformed or forged values never touch the database:

1. Values without the `pl_` prefix go to `verifyPreviewToken()`, which checks the signature before expiry. Valid tokens return `valid`, verified expired tokens return `expired`, and everything else returns `invalid`, with no database read.
2. Share link tokens must have three parseable parts, a valid ULID `id`, a decoded `contentId` containing `:`, and a valid HMAC checked with `crypto.subtle.verify`. Any failure returns `invalid` with no database read.
3. One primary-key query loads the row from `_emdash_preview_links`, joined to its creator in `users`.
4. If no row exists (including before the migration has run), EmDash checks the ULID's timestamp. Under D1 Sessions, a read replica can lag behind a newly created link, so a missing row whose ULID is less than two minutes old (and not in the future) resolves as `valid`; older missing rows resolve as `expired`.
5. If the row's `collection` or `entry_id` differs from the signed `contentId`, the outcome is `invalid`.
6. If `revoked_at` is set, or the creator is missing, disabled, or doesn't hold `content:read_drafts`, the outcome is `revoked`.
7. If `expires_at` isn't after `now`, the outcome is `expired`.
8. Otherwise, the outcome is `valid`.

Any other database error during lookup is logged with the `[preview-links]` prefix and treated as `invalid`, so the visitor sees the published page instead of an error.

### Middleware

In `astro/middleware/request-context.ts`, requests without `_preview` run no new code. Every request carrying `_preview` opts out of the route cache, as today, and branches on the outcome from `resolvePreviewLink()`:

- On `valid`, the request gets draft access to the target entry and `Cache-Control: private, no-store`, as today. For share links, an `after()` task increments `view_count` and sets `last_viewed_at` if three things hold: the request is a document `GET`, the visitor isn't signed in with `content:read_drafts`, and the request isn't a prefetch (`Sec-Purpose`, or `Purpose` when `Sec-Purpose` is absent, doesn't contain `prefetch` or `prerender`). Legacy tokens have no row, so their views aren't counted. A failed write is logged and doesn't affect the response.
- On `expired` or `revoked`, document requests receive the `410` page with `Cache-Control: private, no-store`. A document request is a `GET` or `HEAD` whose `Sec-Fetch-Dest` is `document`, or without that header whose `Accept` includes `text/html`. Non-document requests continue as if `_preview` were absent and keep their own headers.
- On `invalid`, the request continues as if `_preview` were absent, serving the published page with its normal headers.

### The 410 page

`renderPreviewLinkPage()` in `preview/expired-page.ts` returns self-contained HTML with inline CSS and no external requests. Responses carry status `410`, `Content-Type: text/html; charset=utf-8`, `Cache-Control: private, no-store`, and `X-Robots-Tag: noindex`, support light and dark mode via `color-scheme: light dark`, and follow the locale's text direction.

The page shows the site title (when set), an isometric illustration of an EmDash-branded tile under a `?_preview=pl_…` link card (badged with a clock when expired and a no-entry sign when turned off), the heading ("This preview link has expired" or "This preview link was turned off"), and "Ask the person who shared it for a new link." Signed-in visitors with `content:read_drafts` also get an **Open in EmDash** button linking to the entry in the admin.

Strings are localized through `loadPreviewLinkPageLabels()` in `@emdash-cms/admin/locales/server`, which uses the same server catalog loader as the visual editing toolbar and four stable message IDs (`previewLinkPage.expired`, `previewLinkPage.revoked`, `previewLinkPage.askForNewLink`, and `previewLinkPage.openInAdmin`). Every dynamic value on the page is HTML-escaped.

### Data model

Migration `103_preview_links` creates `_emdash_preview_links`:

| Column           | Type    | Notes                                                                |
| ---------------- | ------- | -------------------------------------------------------------------- |
| `id`             | text    | Primary key; a ULID that is part of the token                        |
| `collection`     | text    | Not null                                                             |
| `entry_id`       | text    | Not null; the per-locale row id                                      |
| `label`          | text    | `null` when the link has no label; the API accepts up to 80 characters |
| `created_by`     | text    | Not null; no foreign key                                             |
| `created_at`     | text    | Not null; ISO timestamp                                              |
| `expires_at`     | text    | Not null; ISO timestamp                                              |
| `revoked_at`     | text    | Set when the link is turned off                                      |
| `revoked_by`     | text    | Who turned it off                                                    |
| `last_viewed_at` | text    | When it was last opened                                              |
| `view_count`     | integer | Not null, default `0`                                                |

Three indexes support lookup, revocation by creator, and cleanup: `idx__emdash_preview_links_entry` on `(collection, entry_id)`, `idx__emdash_preview_links_created_by` on `created_by`, and `idx__emdash_preview_links_expires_at` on `expires_at`. Every migration statement uses `ifNotExists`, so `up()` can restart safely after a partial run on D1.

`created_by` has no foreign key. Leaving rows in place when a user is deleted lets those links resolve as `revoked` instead of disappearing as missing rows (where a link under two minutes old would still be accepted by the replica grace window).

Because share links depend on the source site's preview secret and user accounts, snapshots exclude `_emdash_preview_links` (`EXCLUDED_PREFIXES` in `api/handlers/snapshot.ts`) and site transfer classifies the table as non-portable `"auth"` (`transfer/format/columns.ts`).

Old rows are cleaned up lazily. Each time a link is created, an `after()` task deletes up to 1,000 rows that expired or were turned off more than 30 days earlier, batched for D1's bind-parameter limit. Deleting a row doesn't break its `410` page: the token's signature still verifies, and a missing row older than two minutes still resolves as `expired`.

### Settings and lifetimes

Site-wide lifetime settings live in the `emdash:preview_links` option as `{ defaultLifetime, maxLifetime }` in seconds. Because it isn't a `site:` key, it stays out of `getSiteSettings()` and snapshots. Both values come from five fixed choices (1 hour, 1 day, 7 days, 14 days, and 30 days), and `defaultLifetime` can't exceed `maxLifetime`. Both default to 7 days, preserving the #5092 ceiling until an administrator raises `maxLifetime` to 14 or 30 days (or lowers either setting down to 1 hour). Missing or invalid stored values fall back to the defaults, and changing settings doesn't alter existing links.

In API requests, `expiresIn` accepts a positive integer number of seconds or a duration string such as `"1h"`, `"7d"`, or `"2w"` (units `s`, `m`, `h`, `d`, and `w`). Omitting `expiresIn` uses `defaultLifetime`. Values that fail to parse or exceed `maxLifetime` return `400 VALIDATION_ERROR` with a message naming the current limit (for example, `expiresIn must be a duration such as "1h" or a whole number of seconds, up to 7 days`). Because `maxLifetime` tops out at 30 days, no link expires more than 30 days after creation or its latest extension. A creator, Editor, or Administrator can extend an active link again, so the limit applies to each period, not the link's total life.

### Permissions

Share links add no new RBAC permissions and reuse existing content and settings checks:

| Action                                 | Required permission                                                                            |
| -------------------------------------- | ---------------------------------------------------------------------------------------------- |
| List an entry's links or create a link | `content:read_drafts`                                                                          |
| Copy, extend, or turn off one link     | The link's creator, or `content:edit_any`                                                      |
| Turn off all links for an entry        | `content:read_drafts`, plus `requireOwnerPerm` (`content:edit_own` as author, or `content:edit_any`) |
| List or turn off all links on the site | `settings:manage`                                                                              |
| Read lifetime settings                 | `settings:read` (also returned in an entry's link list to anyone with `content:read_drafts`)   |
| Change lifetime settings               | `settings:manage`                                                                              |

Because anyone who can list an entry's links can already read that draft, seeing the link metadata exposes no new draft content. Callers who can't manage a link still see it in the entry's list, with `url: null` and `canManage: false`. For turning off all of an entry's links, `requireOwnerPerm(user, entry.authorId, "content:edit_own", "content:edit_any")` admits the entry's author (Author role or above), Editors, and Administrators.

For API tokens, entry routes fall under the existing `/_emdash/api/content` rules and settings routes fall under `/_emdash/api/settings`. Every entry route requires `content:read`, and writes also require `content:write` through auth middleware. Extending a link (`PATCH /preview-links/{linkId}`) checks `content:read` in the route in addition to `content:write`, because extending a link grants more draft access; turning a link off (`DELETE`) needs only `content:write`. Three new rules in `astro/middleware/auth.ts` cover `/_emdash/api/preview-links`, ordered first-match-wins so the site-wide revoke rule precedes the general write rule:

| Path prefix                         | Method | Scope             |
| ----------------------------------- | ------ | ----------------- |
| `/_emdash/api/preview-links/revoke` | Write  | `settings:manage` |
| `/_emdash/api/preview-links`        | `GET`  | `settings:read`   |
| `/_emdash/api/preview-links`        | Write  | `content:write`   |

### Losing draft access

Resolution always checks the creator's live account state and returns `revoked` whenever the creator is deleted, disabled, or lacks `content:read_drafts`, regardless of what the link row says. So that re-enabling or promoting an account later doesn't bring old links back, EmDash also sets `revoked_at` on all of that user's active links in three paths:

- `POST /_emdash/api/admin/users/{id}/disable`, in the same transaction as disabling the user.
- `PUT /_emdash/api/admin/users/{id}` when the new role lacks `content:read_drafts`, in the same transaction as the role update.
- External auth role sync when a synced role lacks `content:read_drafts`. If writing `revoked_at` fails, the error is logged without blocking the request, and the live creator check still stops the links.

With external auth and `syncRoles: true` (off by default), a role downgrade in the identity provider reaches EmDash on the user's next authenticated request. When `syncRoles` is off, or when a user is removed from the identity provider, their links keep working until an administrator disables or demotes them in EmDash, or until the links expire.

### API

All routes live under `/_emdash/api`, return `ApiResult` bodies through the shared helpers, require `X-EmDash-Request` on session-authenticated writes, and validate JSON bodies with Zod. Handlers live in `api/handlers/preview-links.ts`.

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

`PreviewLinkItem` has the shape `{ id, label, createdBy: { id, name }, createdAt, expiresAt, lastViewedAt, viewCount, url, canManage }`, where `url` is absolute on the site origin or `null` when `canManage` is false. `PreviewLinkSiteItem` omits `url` and adds `entry: { collection, collectionLabel, id, title }`. `expiresAt` is an ISO timestamp on `PreviewLinkItem` and `PATCH` responses, and a Unix timestamp in seconds on `preview-url` to preserve its existing contract.

Both list endpoints return active links only: not turned off, not expired, and created by an existing, enabled user who holds `content:read_drafts`. An entry's list returns its 100 newest links. The site-wide list paginates newest first by ID using the standard cursor (default limit 50, max 100), loading collections once and entry titles per collection in batches. Links for a trashed or deleted entry remain listed and active until they expire or someone turns them off; opening one renders the site's normal not-found page.

Creating a link trims `label`, stores an empty label as `null`, and builds URLs through the path resolver shared with `preview-url` in `api/preview-paths.ts` (including `EMDASH_PREVIEW_PATH_PATTERN`). Extending sets expiry to the requested lifetime (or `defaultLifetime` if omitted) from now, never moving an existing expiry earlier; extending an expired or turned-off link fails with `400 INVALID_STATE` instead of bringing it back. Turning a link off records `revoked_at` and `revoked_by`, and succeeds if the link is already off.

To avoid creating a new database row every time someone presses **Preview**, `POST /content/{collection}/{id}/preview-url` reuses an existing link when it can. It keeps its request shape and site-relative `url`, adds `id` to the response, and returns the caller's newest active unlabelled link for that entry (including unlabelled links created in the Share dialog) if it still has more than half the requested lifetime left and expires no more than a minute past what a new link would get. Otherwise it creates a new link.

Error responses follow the standard API codes:

| Status | Code                 | When                                                                      |
| ------ | -------------------- | ------------------------------------------------------------------------- |
| `400`  | `VALIDATION_ERROR`   | Invalid request body or `expiresIn` value                                 |
| `400`  | `INVALID_JSON`       | Body isn't valid JSON                                                     |
| `400`  | `INVALID_CURSOR`     | Invalid pagination cursor on the site list                                |
| `400`  | `INVALID_STATE`      | Extending a link that has expired or been turned off                      |
| `401`  | `NOT_AUTHENTICATED`  | Missing session or API token                                              |
| `401`  | `INVALID_TOKEN`      | Invalid API token                                                         |
| `403`  | `CSRF_REJECTED`      | Session-authenticated write missing `X-EmDash-Request`                    |
| `403`  | `FORBIDDEN`          | Missing permission, or caller can't manage the link                       |
| `403`  | `INSUFFICIENT_SCOPE` | API token lacks the required scope                                        |
| `404`  | `NOT_FOUND`          | Unknown link ID, or unknown entry in an existing collection               |
| `500`  | `CONTENT_GET_ERROR`  | Unknown collection (matching other content routes)                        |
| `500`  | `NOT_CONFIGURED`     | EmDash runtime isn't initialized                                          |
| `500`  | `PREVIEW_LINK_ERROR` | Unexpected failure (logged with the `[preview-links]` prefix)             |

### Admin

Both admin screens use Kumo components and the shared `DataTable`, localize all strings through Lingui, use logical Tailwind classes for right-to-left layouts, and render user-entered text inside `<bdi>`.

In the editor bar, a **Share** button sits beside **Preview** for saved entries in collections that support preview, collapsing to an icon on narrow bars. **Preview** opens the caller's share link from the preview URL endpoint. If that request fails, both the editor and the calendar's entry panel show "Couldn’t open the preview" with the server's message instead of falling back to the published page.

`ShareLinksDialog` is a Kumo `LayerDialog` with the description "Anyone with a link can see the latest saved draft." At the top, a create bar pairs a label input (placeholder "Who’s it for? (optional)", accessible name "Who the link is for") with a lifetime select (accessible name "Expires after", preselected to **Default** and capped at **Maximum**) and a **Create link** button. After the link is created and the list refreshes, EmDash tries to copy the URL to the clipboard; if a browser blocks the delayed clipboard write, the row's **Copy** button is the fallback.

Below the create bar, a **Links** heading shows the link count and a table with **Link**, **Expires**, and **Views** columns (or "No links yet" when empty). Unlabelled links show "Preview link", links created by someone else show "by {name}", and hovering **Views** reveals when the link was last opened; on narrow screens, expiry and views fold beneath the link name. Rows the caller can manage have **Copy** and a **…** menu with **Extend** and **Turn off** (which prompts for confirmation). Extending toasts "Link extended" with the new expiry, or "Link unchanged" if the link already expires later than the default lifetime from now. **Turn off all** appears in the header only when the caller can revoke the entry's links and there is either more than one link or a link they can't manage individually.

**Settings** > **Preview links** is an administrator-only page described as "Let people without an account see a draft." Its **Link lifetime** section exposes **Default** ("For new links") and **Maximum** ("Longest anyone can pick"), saving on change; **Default** only lists values up to **Maximum**, and lowering **Maximum** below **Default** lowers **Default** to match. Below it, **Active links** shows the total count, a **Turn off all** action when more than one link is active, a **Load more** button for pagination, and a table with **Draft** (linking to the entry in the editor), **Label**, **Created by**, **Expires**, and **Views** columns. Rows the caller can manage have a **…** menu with **Extend** and **Turn off**. On narrow screens, **Created by** and **Views** hide while label and expiry fold under the draft title.

In `@emdash-cms/admin`, `lib/api/preview-links.ts` adds the share-link client functions, and `requestPreviewUrl()` throws on failure while returning `null` only on `NOT_CONFIGURED`. `getPreviewUrl()` keeps its existing contract and returns `null` on any failure.

## Compatibility and migration

This ships as a minor release for `emdash` and `@emdash-cms/admin`. It adds share links and changes two defaults, both called out in the changeset.

Existing stateless preview URLs continue working until they expire, though opening an expired one in a browser now returns the `410` page instead of the published page. The public helpers `getPreviewUrl()`, `generatePreviewToken()`, and `verifyPreviewToken()` in `emdash` don't change, and `getPreviewUrl()` in `@emdash-cms/admin` still returns `null` on any failure. Because `verifyPreviewToken()` doesn't check share links and reports a `pl_` value as `malformed`, site code that verified URLs from the admin's **Preview** button should check `isPreview` from `getEmDashEntry()` instead. Code running outside EmDash's middleware, such as a separate Worker, can't validate share links.

Two defaults change:

- The admin's **Preview** button creates 7-day links instead of 1-hour links. Administrators who want 1-hour links can set **Default** to 1 hour in **Settings** > **Preview links**.
- `POST /content/{collection}/{id}/preview-url` now creates or reuses a stored share link and adds `id` to its response. Without `expiresIn`, links last the site default instead of 1 hour. `expiresIn` still accepts up to 7 days by default, and accepts up to 14 or 30 days once an administrator raises **Maximum**, letting middleware that requests values such as `"336h"` work once configured.

Migration `103_preview_links` only creates a new table and its indexes, so application code running before the migration is unaffected during a rolling deploy. Rolling back leaves the table unused: tokens from the stateless helpers keep working, while older code treats `pl_` share links as malformed and serves the published page.

## Security and privacy

- **Draft scope and creator revocation.** A share link grants the exact same single-entry draft access as a verified preview token through `query.ts`, and only users holding `content:read_drafts` can create one. Because resolution checks the creator's live account state, disabling, deleting, or demoting a user stops their links immediately (subject to the external-auth `syncRoles` timing in [Losing draft access](#losing-draft-access)).
- **Forgery resistance.** Share link HMACs are verified in constant time before any database read, so guessing tokens causes no database load. Resolution also verifies that the database row matches the signed `collection` and `entry_id`.
- **Database disclosure.** `_emdash_preview_links` stores neither the token nor a hash of it. Unless `EMDASH_PREVIEW_SECRET` is set in the environment, however, the preview secret itself lives in the same database's `options` table, so a leaked database copy can still mint valid links. The documentation advises operators to rotate the preview secret after a database leak.
- **Lifetime bounds.** The maximum stays 7 days by default, matching #5092. Letting administrators raise it to 14 or 30 days (or lower it to 1 hour) answers the reason for the cap in #5092 because links can now be turned off individually, per entry, or site-wide and die with their creator's access. Extending an active link starts a new period up to the current maximum, so repeatedly extended links have no total time limit.
- **URL exposure.** Only a link's creator and users with `content:edit_any` receive its URL from the API. Other users with draft access see only its metadata (label, creator, expiry, and views), and the site-wide list never includes URLs.
- **Caching, indexing, and referrers.** Draft responses and the `410` page send `Cache-Control: private, no-store`, the `410` page adds `X-Robots-Tag: noindex`, and every request carrying `_preview` opts out of the route cache. No custom `Referrer-Policy` is added because browsers already default to `strict-origin-when-cross-origin`, keeping query strings out of cross-origin `Referer` headers.
- **Escaping and visitor privacy.** Labels render as plain text in the admin and never appear on the `410` page, which HTML-escapes the site title and every other dynamic value. View tracking records only a count and a last-viewed timestamp, with no IP addresses or user agents, and skips signed-in team members and prefetches.

## Performance

Logged-out requests without `_preview` run no new code and add no queries, so the query-count snapshots don't change.

A request with a valid share link runs one query: a primary-key lookup on `_emdash_preview_links` joined to `users` by primary key. Valid legacy tokens and malformed or forged values run no database queries. Rendering the `410` page also reads the site title, so a browser visiting an expired legacy token runs one query and visiting an expired or turned-off share link runs two. View-count updates run in `after()`, once the response has been sent.

In the admin, loading an entry's links fetches the links and lifetime settings in parallel. The site-wide list runs one count query, one page query, one collections query, and batched title queries for each collection on the page. Storage growth is bounded by lazy cleanup, which deletes up to 1,000 rows that ended more than 30 days earlier each time a link is created.

## Failure handling

- If the link lookup query fails, EmDash logs `[preview-links] link lookup failed` and falls back to the published page.
- If a view-count write or cleanup batch fails, the error is logged and doesn't affect the response.
- Under D1 Sessions, a newly created link resolves as `valid` for up to two minutes on a replica that hasn't received the row yet. A link that was just turned off may also keep opening briefly on a lagging replica.
- If external auth role sync fails to write `revoked_at` for a demoted user, the request continues and the live creator check on resolution still blocks their links.
- If an extend races with a link expiring or being turned off, the update rejects it with `INVALID_STATE` instead of bringing the link back.

## Verification

- **Cross-dialect integration** (`tests/integration/preview/share-links.test.ts`): migration re-run idempotency; create, reuse, extend, and turn off (single, per-entry, and site-wide); cleanup; creator deletion, disabling, and demotion; settings and lifetime validation; and resolution of forged signatures, missing rows inside and outside the two-minute grace window, and valid legacy tokens.
- **API routes** (`preview-links-routes.test.ts`, `preview-url-route.test.ts`): role permissions, ownership rules, token scopes, turning off a user's links on disable or demotion (and keeping them off if re-enabled), settings access, lowering and raising the maximum (including the 7-day default and 30-day ceiling), link reuse, and response shapes.
- **Middleware** (`request-context-share-links.test.ts`): valid share links rendering drafts and counting document views while skipping team members; turned-off links returning `410` for documents and the published page for other requests; expired legacy tokens returning `410` (with **Open in EmDash** for team members); and malformed tokens rendering the published page.
- **Token scopes and external auth** (`preview-links-token-scope.test.ts`, `external-auth-provider-role.test.ts`): scope enforcement on preview-link routes and link revocation on synced role downgrades.
- **Admin UI** (`ShareLinksDialog.test.tsx`, `PreviewLinkSettings.test.tsx`, `ContentEditor.test.tsx`): listing, creating, copying, extending, turning off, when **Turn off all** appears, and the preview error path.
- **Manual checks:** Both admin screens and the `410` page in light and dark mode, in Arabic, at phone width, and with worst-case data (long, unbroken, and right-to-left labels, long creator names, and large view counts).

## Rollout and implementation

This ships in a single pull request ([#5574](https://github.com/emdash-cms/emdash/pull/5574)) without a feature flag, together with a minor changeset for `emdash` and `@emdash-cms/admin` and documentation updates in `guides/preview.mdx` and `deployment/secrets.mdx`. The changeset calls out the changed defaults, and administrators who prefer 1-hour links can restore them in **Settings** > **Preview links**.

## Alternatives

- **Keep stateless tokens and only fix the silent failures.** Adding a `410` page and an editor error toast ends the confusion, but links still can't be listed or revoked, so lifetimes must stay short and sites keep their custom middleware.
- **Add a configurable default under the 7-day cap without storing links.** This removes the middleware for shorter lifetimes, but links stay unrevocable and two-week reviews still don't fit.
- **Sign a revocation counter into every token.** A counter stored beside the preview secret could end every link at once with no extra query, but it can't turn off one link, list active links, or count views.
- **Store a hash of the token**, as Public Post Preview 4 does. Hashing protects against a database leak only when the preview secret lives outside that database, and it prevents EmDash from rebuilding the URL for **Copy**.
- **Remove the maximum lifetime cap.** A leaked or forwarded link could then expose drafts indefinitely.

## Drawbacks

- Validating a share link adds one database query to preview requests, whereas stateless tokens run none.
- The feature adds a new table, a settings option, nine new endpoints across six route files, and two admin screens to maintain.
- Links on a trashed or deleted entry stay active until they expire or someone turns them off.
- Admin-made links last 7 days by default instead of 1 hour, so a forwarded link stays valid longer unless someone turns it off.
- `verifyPreviewToken()` can't validate share links outside EmDash's middleware.

## Open questions

- **Ideas Discussion.** No Ideas Discussion exists yet; one should be opened before this RFC leaves draft.
- **Raising the maximum above 7 days.** Letting administrators raise the ceiling to 14 or 30 days needs support from the Maintainer who set the 7-day cap in #5092.
- **Read-only mode ([#5079](https://github.com/emdash-cms/emdash/pull/5079)).** The pending read-only mode RFC keeps `POST /content/{collection}/{id}/preview-url` available during a freeze because it "Signs a preview URL". With share links, that route can insert a row, and the share-link endpoints add writes of their own. Because `_emdash_preview_links` is classified as `auth`, #5079's database triggers don't guard it, so only its request fence and allowlist decide which routes remain open. View counts, cleanup, and revocations from disable or role sync keep writing without an exemption, while `PUT /settings/preview-links` stays frozen like other settings. Whichever proposal is accepted second should settle the freeze policy. A reasonable split: keep **Preview** working, allow turning links off as an access removal, refuse creating and extending links from the dialog and API, and let view counts and cleanup continue as read-triggered bookkeeping.
