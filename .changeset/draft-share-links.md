---
"emdash": minor
"@emdash-cms/admin": minor
---

Adds share links for drafts. Editors can see, extend, and turn off the preview links for an entry, and administrators set how long links last without custom middleware.

- **Share** in the editor bar opens a dialog that lists the entry's active links with when each expires and how often it has been opened. Editors can create a labelled link with its own lifetime, copy it, extend it, or turn it off.
- **Settings** > **Preview links** sets the **Default** lifetime for new links (7 days unless changed) and the **Maximum** lifetime anyone can pick (7 days unless raised, up to 30 days), lists every active link on the site, and can turn them all off.
- A link stops working when it expires, when someone turns it off, or when its creator is disabled, deleted, or loses draft access. Restoring the account doesn't bring its links back.
- A browser that opens an expired or turned-off link sees a page that says so (HTTP `410`), instead of the published page with no explanation.

#### Changed defaults

The admin's **Preview** button creates a 7-day link instead of a 1-hour one, and opens the same link again while more than half of its lifetime remains. To keep 1-hour links, set **Default** to 1 hour in **Settings** > **Preview links**.

`POST /_emdash/api/content/{collection}/{id}/preview-url` returns a stored link and adds its `id` to the response. `expiresIn` defaults to the site's **Default** lifetime instead of 1 hour, and accepts up to the site's **Maximum**: 7 days, as before, until an administrator raises it to 14 or 30 days. Middleware that asks for longer, such as `"336h"`, works once **Maximum** allows it.

The **Preview** button shows an error when it can't create a link, instead of opening the published page.

#### Compatibility

Preview URLs issued before the upgrade keep working until they expire. `getPreviewUrl()`, `generatePreviewToken()`, and `verifyPreviewToken()` are unchanged. Expired tokens from `getPreviewUrl()` and `generatePreviewToken()` now get the `410` page too.

`verifyPreviewToken()` doesn't check links created in the admin or through the preview URL endpoint; their `_preview` value starts with `pl_`, and the EmDash middleware checks them. Code that called `verifyPreviewToken()` on a URL from the admin's **Preview** button now gets `{ valid: false, error: "malformed" }`. Inside the site, use the `isPreview` value that `getEmDashEntry()` returns instead.
