---
"emdash": minor
"@emdash-cms/admin": minor
---

Adds site and byline profile links. Core emits `<link rel="me">` site-wide for verified site profiles and on author archive pages for verified byline profiles. Schema.org `sameAs` preferences are stored but do not change JSON-LD output in this release.

- **Publisher identity (`site:identity`)**: Site settings now describe the publisher as an `Organization` or `Person` with an open list of profile links, optional organization metadata (logo, address, identifiers, policies), and `getSiteIdentity()` for themes. Existing `site:social` values and `settings.social` continue working without changes.
- **Unified SEO & Profile settings**: The admin replaces **Settings → Social** with the **Publisher Identity** section inside **Settings → SEO** (and redirects `/settings/social` to `/settings/seo`), and adds **Settings → Profile** so signed-in users can manage their own `profileLinks` across all locales.
- **Author & guest bylines**: User-linked bylines inherit `profileLinks` from the linked user, guest bylines store their own `profileLinks`, and bylines support localized `jobTitle` values. Byline API responses may return `profileLinks: null` when no links are stored.
- **Head output**: Core emits `<link rel="me">` tags for site links and author-archive byline links marked `relMe` when they resolve to HTTPS URLs. Themes pass author data through `createPublicPageContext({ authors })`; plugin hooks receive only the public `BylineInfo` fields. Profile-link values with malformed Unicode are rejected on input and do not resolve to public URLs if already stored. Other invalid stored links are dropped from output and logged with a `[seo]` prefix. This release does not change JSON-LD output.
- **Database & site transfer**: Adds additive columns on `users` and `_emdash_bylines` via automatic forward-only migration, and includes `site:identity`, byline `jobTitle`/`profileLinks`, and user `profileLinks` in site exports. Profile-link values are limited to 2048 characters in API and transfer input. Imports do not apply exported user profile links to mapped target accounts; account profile data remains target-owned. Packages containing these fields require this release or later to import.
