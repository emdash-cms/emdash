# emdash

## 1.9.0

### Patch Changes

- [#5619](https://github.com/emdash-cms/emdash/pull/5619) [`94f5026`](https://github.com/emdash-cms/emdash/commit/94f502682356ff6ba112c5847f2b25c2bd1f7076) Thanks [@eisenbruch](https://github.com/eisenbruch)! - Records how each change was made: audit-log entries now store the actor's `source` (`api`, `mcp` or `visual-editor`) next to `userId`, so a change made through MCP can be told apart from one made in the admin or through the REST API. The REST content routes for create, update, publish, unpublish, schedule and discard-draft (and the content update, through the shared save) now pass `source: "api"` on `event.actor`, as delete, restore and unschedule already did, and MCP `content_create` and `content_update` pass `source: "mcp"` like the other MCP tools.

- [#5491](https://github.com/emdash-cms/emdash/pull/5491) [`1f93537`](https://github.com/emdash-cms/emdash/commit/1f93537a4653c8635fb47eebddd318be382d3f30) Thanks [@emdash-autofix](https://github.com/apps/emdash-autofix)! - Fixes external-auth sites returning `400 NOT_SUPPORTED` for their own provider's public login, callback, and sync routes when the auth provider ID matches the external auth type. Other providers' sign-in routes and built-in OAuth sign-in routes remain blocked.

- [#5576](https://github.com/emdash-cms/emdash/pull/5576) [`c3c0bef`](https://github.com/emdash-cms/emdash/commit/c3c0bef12414b7fb4960e6947edd1c14510b26bd) Thanks [@emdash-autofix](https://github.com/apps/emdash-autofix)! - Fixes the default `robots.txt` blocking search engines from fetching uploaded images and other public media. Crawlers can now access `/_emdash/api/media/file/`, while admin and other API routes remain disallowed. Custom `robots.txt` values are unchanged; if yours disallows `/_emdash/`, add `Allow: /_emdash/api/media/file/` to let search engines fetch public media.

- [#5623](https://github.com/emdash-cms/emdash/pull/5623) [`1734870`](https://github.com/emdash-cms/emdash/commit/1734870cb9f3159d1c84bbab537765b21c701619) Thanks [@emdash-autofix](https://github.com/apps/emdash-autofix)! - Fixes duplicate cron task execution when multiple processes share a PostgreSQL database and try to claim the same due tasks concurrently.

- [#5721](https://github.com/emdash-cms/emdash/pull/5721) [`f900a05`](https://github.com/emdash-cms/emdash/commit/f900a055680a73427f5e0eb1e1d4439c94486baa) Thanks [@Yusaku01](https://github.com/Yusaku01)! - Fixes a bug where restoring a revision kept later values in fields that were empty when the revision was saved. The fix applies to revisions saved after upgrading.

- [#5543](https://github.com/emdash-cms/emdash/pull/5543) [`848dba2`](https://github.com/emdash-cms/emdash/commit/848dba29be8f50322f371062ba0f73ab927e30a5) Thanks [@swissky](https://github.com/swissky)! - Fixes image optimization, route-cache tagging, and `publicUrl` rewriting for media stored under nested storage keys (keys containing `/`, such as S3 folder prefixes). Previously, nested keys were skipped by the image components, returned `404` from `/_image`, and bypassed media route caching.

- [#5651](https://github.com/emdash-cms/emdash/pull/5651) [`848b01d`](https://github.com/emdash-cms/emdash/commit/848b01d9a438e79334b54bfb21e3dc07a9bc9294) Thanks [@emdash-autofix](https://github.com/apps/emdash-autofix)! - Fixes MCP `search` returning empty results when a collection's full-text search index is missing, such as after a D1 export/import. MCP search now attempts the same automatic index repair as REST search before querying.

- [#5540](https://github.com/emdash-cms/emdash/pull/5540) [`9fbe2a0`](https://github.com/emdash-cms/emdash/commit/9fbe2a0205d1b8aab396cc312fccc4363a8fc7c6) Thanks [@emdash-autofix](https://github.com/apps/emdash-autofix)! - Fixes Portable Text bodies disappearing when visual editing is enabled in the dev server. The inline editor now shares a single ProseMirror instance instead of failing with a duplicate keyed-plugin error.

- [#5509](https://github.com/emdash-cms/emdash/pull/5509) [`63289d1`](https://github.com/emdash-cms/emdash/commit/63289d12a5ddfb6273dddd90e1f743b210f7c687) Thanks [@emdash-autofix](https://github.com/apps/emdash-autofix)! - Fixes site exports restarting or failing with `TRANSFER_EXPORT_CONCURRENT_WRITES` when redirects receive traffic but no site content or configuration changes.

- [#5726](https://github.com/emdash-cms/emdash/pull/5726) [`0e718c2`](https://github.com/emdash-cms/emdash/commit/0e718c2bcff546c8f59cff9c785e9f45c0dee39a) Thanks [@saarius](https://github.com/saarius)! - Fixes runtime-installed Registry and Marketplace plugins omitting their admin pages from `/_emdash/api/manifest` on warm Worker isolates and reporting `hasAdminPages: false` (along with empty capabilities, widgets, and hooks flags) in `/_emdash/api/admin/plugins`, so newly installed plugin pages appear immediately in the admin sidebar, sidebar settings, and Plugins Manager.

- [#5663](https://github.com/emdash-cms/emdash/pull/5663) [`1a4f796`](https://github.com/emdash-cms/emdash/commit/1a4f796e8f7ae78b5a9df9a4c22e63bed0c93ded) Thanks [@jigar9998](https://github.com/jigar9998)! - Fixes sitemap `<lastmod>` values for timestamps stored with an hour-only UTC offset, such as `2024-01-01 10:00:00.123456+00` from a PostgreSQL `CURRENT_TIMESTAMP` default. The sitemap now outputs these as W3C dates (`2024-01-01T10:00:00.123Z`) instead of the raw value, which search engines reject as an invalid date.

- [#5614](https://github.com/emdash-cms/emdash/pull/5614) [`c6f31bb`](https://github.com/emdash-cms/emdash/commit/c6f31bbc1f26bdd35f5d183bfbf4badb63290f3a) Thanks [@emdash-autofix](https://github.com/apps/emdash-autofix)! - Fixes WordPress imports so newly created entries receive local media IDs, dimensions, and low-quality placeholders, allowing responsive images to generate `srcset`. A media-only WXR import copies attachments without changing existing entries, while continuing a split import updates only unchanged entries created by that split import.
  
  Use **Continue This Split Import** on the same page for the next part of a split WXR export; **Import Another File** starts an independent import. Imports with URL rewrite failures report errors on completion and retain acknowledged counts and warnings. A split WXR part containing only attachments can be imported for its media without importing its menus or taxonomy terms. Upgrading does not repair previous imports or reconstruct missing cross-part featured-image associations.
  
  Media-only parts do not run the site-wide URL localization pass. After reloading the page or starting an independent import, earlier entries keep their WordPress URLs. To localize those URLs deliberately, use the authenticated `/_emdash/api/import/wordpress/rewrite-urls` API with a reviewed URL map and explicit collection list. This repairs URLs only, not missing image metadata.

- [#5465](https://github.com/emdash-cms/emdash/pull/5465) [`809a08a`](https://github.com/emdash-cms/emdash/commit/809a08ad6043fdd343e1d84a22cb482606e849aa) Thanks [@emdash-autofix](https://github.com/apps/emdash-autofix)! - Fixes native plugin admin pages and widgets with TypeScript or JSX entries served as source (such as `.tsx`) failing to find the admin's Lingui and React Query providers during `astro dev`.
  
  Native plugin authors: source admin code using React Query v5 can share the admin's v5 client without a plugin-local provider. Plugins using another major retain their own dependency, API and provider.
  
  Compiled `.js`, `.mjs` and `.cjs` admin entries in `node_modules` are not included in this React Query sharing fix. If they bundle or resolve a separate copy of React Query, they still need a plugin-local `QueryClientProvider`. Bundled private Lingui copies likewise still need their own `I18nProvider`.
  
  Site components keep their own React Query dependency and provider, including when a site component and a source plugin admin page import the same source module.
- Updated dependencies [[`9c82392`](https://github.com/emdash-cms/emdash/commit/9c82392d8981e669356ae925874c79309c0a186b), [`de751e1`](https://github.com/emdash-cms/emdash/commit/de751e159afe10583ba2ed4f665126d6bdff472b), [`5759ae9`](https://github.com/emdash-cms/emdash/commit/5759ae9e72a54c51edbdf9464e714c51d5acef05), [`28feed5`](https://github.com/emdash-cms/emdash/commit/28feed59be41159f2c9f6bc725e2ebee8f2ed83c), [`0fe541d`](https://github.com/emdash-cms/emdash/commit/0fe541d47ab6fce4f26ac0e0146b2c07c6ca046d), [`70c43da`](https://github.com/emdash-cms/emdash/commit/70c43dabca93deeb16678c1fe21061eac754e516), [`43af837`](https://github.com/emdash-cms/emdash/commit/43af8375983405e82a06bc90521e5873223ad14c), [`ac0af6d`](https://github.com/emdash-cms/emdash/commit/ac0af6d7192f49ea57b7ff7d67b2efe17ef14f54), [`80df98f`](https://github.com/emdash-cms/emdash/commit/80df98ffbbffd4e7a74a3fae5fbeda7d2a2717fd), [`62ff818`](https://github.com/emdash-cms/emdash/commit/62ff81824cd237790340314d0c21c46b2821790e), [`3bccb42`](https://github.com/emdash-cms/emdash/commit/3bccb42a5ee4e2744acfd7f487b87078e8b7e815), [`61489da`](https://github.com/emdash-cms/emdash/commit/61489daa25a140d56d3163f7ae2a354ee3fa4de7), [`da961b6`](https://github.com/emdash-cms/emdash/commit/da961b6cb2e811e850bfaeb1ea59f314c14db186), [`510a0c1`](https://github.com/emdash-cms/emdash/commit/510a0c13bae162b2b9d379a23542c8d35fe1f54c), [`d9fc005`](https://github.com/emdash-cms/emdash/commit/d9fc005242341cd863be74c839a2c8c59cefd613), [`7d83924`](https://github.com/emdash-cms/emdash/commit/7d83924ada44ad4025a676bf99577b8af33c1934), [`1d80ba6`](https://github.com/emdash-cms/emdash/commit/1d80ba66d953cef6035e7197954ed8348a5204e8), [`c69b2d7`](https://github.com/emdash-cms/emdash/commit/c69b2d70617678a28b2a3ab47c8fafb40b11266c), [`e1db82a`](https://github.com/emdash-cms/emdash/commit/e1db82a608810f358cdae1783f82a4366540eee1), [`c6f31bb`](https://github.com/emdash-cms/emdash/commit/c6f31bbc1f26bdd35f5d183bfbf4badb63290f3a), [`9df0b99`](https://github.com/emdash-cms/emdash/commit/9df0b9911794b61842da1bc06fabb7f1143cf174), [`b4dc02c`](https://github.com/emdash-cms/emdash/commit/b4dc02c85022f651b80d723f33c3cea5ffdb8a45), [`a983965`](https://github.com/emdash-cms/emdash/commit/a983965419a29b9c2864cbbb48d4fd18eb207533)]:
  - @emdash-cms/admin@1.9.0
  - @emdash-cms/registry-verification@0.5.0
  - @emdash-cms/gutenberg-to-portable-text@1.9.0
  - @emdash-cms/auth@1.9.0
  - @emdash-cms/blocks@1.9.0

<!-- emdash-changelog-archive: ./changelog/1.6.0-to-1.7.0.md -->

## 1.8.0

### Minor Changes

- [#5364](https://github.com/emdash-cms/emdash/pull/5364) [`a020d98`](https://github.com/emdash-cms/emdash/commit/a020d982a2c494a4ef5c020767f28fef740ce580) Thanks [@ascorbic](https://github.com/ascorbic)! - Adds a declared contract for every plugin hook. Native and sandboxed plugins receive the same event: the fields documented for the hook, filtered by the capabilities the plugin declares. EmDash reads each handler's return value against the shape the hook accepts.
  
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

- [#5240](https://github.com/emdash-cms/emdash/pull/5240) [`a956460`](https://github.com/emdash-cms/emdash/commit/a956460a14c09ddf8bdd2f33c51629acd06419bb) Thanks [@khoinguyenpham04](https://github.com/khoinguyenpham04)! - Adds a generator meta tag to every page that renders `<EmDashHead>`, so the page's HTML names the CMS that made it. The tag shows EmDash's major version only:
  
  ```html
  <meta name="generator" content="EmDash 1" />
  ```
  
  After upgrading, sites using `<EmDashHead>` include the tag with no configuration. To leave it out, set `generator: false`:
  
  ```js title="astro.config.mjs"
  emdash({
  	generator: false,
  });
  ```

- [#5473](https://github.com/emdash-cms/emdash/pull/5473) [`49f64a4`](https://github.com/emdash-cms/emdash/commit/49f64a40223e2d2b4da4d02f8579ec2158f6282a) Thanks [@swissky](https://github.com/swissky)! - Adds manual cache invalidation across the REST API (`POST /_emdash/api/settings/cache/invalidate`), `EmDashClient.invalidateCache()`, and the `emdash cache invalidate` CLI command so administrators and scripts can refresh cached pages and object cache entries after changes made outside EmDash.
  
  Run the CLI with your site URL (`--url` or `EMDASH_URL`) and an API token holding `settings:manage` (plus `content:read` when targeting `--entry`) to invalidate entries, exact paths, custom tags, or all EmDash content and chrome caches:
  
  ```sh
  npx emdash cache invalidate --url https://example.com --entry posts/hello-world
  npx emdash cache invalidate --url https://example.com --path /blog
  npx emdash cache invalidate --url https://example.com --tag all
  npx emdash cache invalidate --url https://example.com --all
  ```
  
  Prefer `--entry` in scripts because `--all` costs several purge requests. Requests are capped at 100 targets and, when route caching is enabled, 10 purge requests per call. When no route cache provider is configured (including `astro dev`), `routeCache` reports `not_configured` while object cache invalidation still applies when an object cache is active. EmDash attempts to record a `cache_invalidate` audit entry for each successful request; audit write failures are logged without failing the completed invalidation. The CLI exits with status `1` on validation, authentication, or provider errors.

- [#5159](https://github.com/emdash-cms/emdash/pull/5159) [`f2619fd`](https://github.com/emdash-cms/emdash/commit/f2619fd9fe8f7bd7f658bb48c1f620183759a39d) Thanks [@khoinguyenpham04](https://github.com/khoinguyenpham04)! - Lets a menu item update change what the item links to. `PUT /_emdash/api/menus/{name}/items/{id}` now accepts `type`, `referenceCollection` and `referenceId`, and accepts `null` for `referenceCollection`, `referenceId` and `customUrl`. Sending `type` replaces the item's whole link: any of `referenceCollection`, `referenceId` and `customUrl` that the update leaves out is cleared. For example, `{ "type": "page", "referenceCollection": "pages", "referenceId": "…" }` turns a custom link into a link to a page. Send `type` whenever you send `referenceCollection` or `referenceId`, and a `type` other than `custom` needs the reference it links through: `referenceId` for `page`, `post` and `taxonomy`, or `referenceCollection` for `collection`. Updates that leave these fields out behave as before.

- [#5472](https://github.com/emdash-cms/emdash/pull/5472) [`f029433`](https://github.com/emdash-cms/emdash/commit/f0294337935afd48b6178cf90fe1fbe5d739d0a3) Thanks [@mvvmm](https://github.com/mvvmm)! - Adds a dark mode variant for images in Portable Text fields. Set `options: { darkVariant: true }` on a `portableText` field, or switch on **Dark mode variant** when you edit the field, and the image settings panel offers **Add dark mode variant** for each image in the text. The option also works on `portableText` fields in block types, and rich text inside a block now has the image settings panel. The variant is stored on the image node as `darkVariant: { asset, width?, height?, blurhash?, dominantColor? }`, in the same shape as the node's own asset, and shares the image's alt text, caption, link, alignment, and display size.
  
  `PortableText` renders both images with the `emdash-image--light` and `emdash-image--dark` classes that `Image` uses, so templates need no change. Seed files can give the variant's `asset` a `$media` reference, and media usage records the variant at `<path>.darkVariant`. Image nodes without a variant are stored and rendered as before.

- [#5266](https://github.com/emdash-cms/emdash/pull/5266) [`a194568`](https://github.com/emdash-cms/emdash/commit/a194568ae13aeea8da8fda8e6872faef7d7208bc) Thanks [@ascorbic](https://github.com/ascorbic)! - Adds a `notFoundLog` option that stops EmDash from recording requests that end in a 404 response. Sites that track 404s elsewhere, or must not store visitors' referrer and user-agent strings, can turn the log off:
  
  ```js
  emdash({
  	notFoundLog: false,
  });
  ```
  
  With `notFoundLog: false`, a 404 response no longer writes a row to the 404 log, so it no longer causes a database write. Redirect and gone rules still match, and redirect hit counts still update. Paths logged earlier stay in the **404 Errors** tab on the **Redirects** page. Sites that leave the option out keep logging as before.

- [#5470](https://github.com/emdash-cms/emdash/pull/5470) [`22744e3`](https://github.com/emdash-cms/emdash/commit/22744e3a767eb2954fa547e57f4ad802baea0e5c) Thanks [@mvvmm](https://github.com/mvvmm)! - Adds an opt-in dark mode variant to `image` sub-fields in repeaters, so editors can pick a second image for dark color schemes in each row, such as a logo strip. Set `darkVariant: true` on the sub-field, next to its `type`, or switch on **Dark mode variant** for the sub-field in the field editor:
  
  ```json
  { "slug": "logo", "label": "Logo", "type": "image", "darkVariant": true }
  ```
  
  It works in collection repeaters and in repeaters inside block types. The variant is stored under the row's image value as `darkVariant`, the same shape as top-level image fields, so `<Image image={row.logo} />` renders both images with no template change. The schema API, block type validation, and seed validation reject `darkVariant` on a sub-field that is not an `image`, or with a non-boolean value. In a block type, a list whose image sub-field sets `darkVariant` opens its items to edit them instead of showing a table.

### Patch Changes

- [#5399](https://github.com/emdash-cms/emdash/pull/5399) [`b23c4a7`](https://github.com/emdash-cms/emdash/commit/b23c4a7b4bbb38b07a7d17f84765ab5983709ead) Thanks [@swissky](https://github.com/swissky)! - Adds `@emdash-cms/internal-utils`, a new internal dependency of `emdash` and `@emdash-cms/admin` that holds the slug, HTML block, table, video block, editorial anchor and co-editing helpers both packages share. It installs automatically, and existing imports from `@emdash-cms/admin/slugify`, `@emdash-cms/admin/html-block`, `@emdash-cms/admin/portable-text-table` and `@emdash-cms/admin/internal/*` keep working. `@emdash-cms/internal-utils` is not a public API: do not import it directly, because its exports may change without notice.

- [#5480](https://github.com/emdash-cms/emdash/pull/5480) [`bb9a90f`](https://github.com/emdash-cms/emdash/commit/bb9a90f58bf8a9f631c21da7e01828ea73ed7cd7) Thanks [@swissky](https://github.com/swissky)! - Updates `GET /_image` for compatibility with Astro 7.5's split `{ build, runtime }` `AstroConfig["image"]["service"]` type and optional `service.config`. The endpoint now resolves the runtime image service and defaults omitted `service.config` to `{}` before invoking `parseURL` and `transform`, preserving stock Sharp detection, safe crop-position fallback, canonical URL redirects, media cache tagging, and custom runtime services across both flattened and split service configs.

- [#5413](https://github.com/emdash-cms/emdash/pull/5413) [`cdad3d7`](https://github.com/emdash-cms/emdash/commit/cdad3d7f211183dc44c9f9a92329daf4fde23aa5) Thanks [@ziscross-gh](https://github.com/ziscross-gh)! - Fixes `emdash media repair-usage` stalling on a large collection on D1. After a run stops with `CONTENT_USAGE_QUERY_LIMIT`, running it again now gets further each time instead of stopping at the same entry, so collections that could not finish before can finish. Repair still starts from the first entry on every run and has no cursor, so a collection too large to re-check within one request still needs [incremental maintenance recovery](https://docs.emdashcms.com/guides/media-library/#recover-an-interrupted-usage-repair).

- [#4985](https://github.com/emdash-cms/emdash/pull/4985) [`34c2818`](https://github.com/emdash-cms/emdash/commit/34c2818c57d68ad9c1048eccd703640bc339d0c4) Thanks [@mvvmm](https://github.com/mvvmm)! - Fixes the blurhash placeholder never showing on `<Image>`, Portable Text images and galleries while the image loads. The inline style used invalid `background` shorthand, so browsers dropped it and the image box stayed blank until the file arrived. The placeholder is now removed once the image loads or fails, so it never shows through the transparent areas of PNGs. To do this, pages that render these components now load a small client-side script, even with `placeholder={false}`. Without JavaScript, the placeholder stays behind the image. If your site has a strict Content Security Policy, check that it allows this script.

- [#5387](https://github.com/emdash-cms/emdash/pull/5387) [`5d2f9c6`](https://github.com/emdash-cms/emdash/commit/5d2f9c69ba3bd95b9129fc1210f68e19e69efcf2) Thanks [@ascorbic](https://github.com/ascorbic)! - Fixes API request size limits being bypassed by chunked or understated-`Content-Length` bodies: EmDash now counts the bytes a request actually sends and answers `413` once a route's limit is passed, instead of reading the body into memory in full.
  
  API routes that take a JSON, text or form body accept up to 10 MiB, the limit JSON routes already applied when a request declared its length. Routes with their own limits keep them, now counted on actual bytes:
  
  - Media uploads and replacements: the configured `maxUploadSize`, plus 64 KiB for multipart framing and form fields. Uploads to a media provider now follow the same body limit; before, only the file inside the body was checked, after the whole body had been read.
  - Direct media uploads to a pending item and site import package files still stream to storage and are limited by their declared size, as before.
  - Site import manifests: 8 MiB, as before.
  - Plugin routes that declare a request body: their declared `maxBytes` (1 MiB by default, at most 8 MiB), as before.
  
  These routes had no limit before and now have one:
  
  - Plugin routes without a request declaration: 100 MiB. This leaves room for form submissions from `@emdash-cms/plugin-forms`, which send each attached file of up to 10 MiB base64-encoded in the JSON body; a submission with seven files at that size still fits.
  - The MCP endpoint: room for a base64-encoded file of `maxUploadSize`, plus 10 MiB (about 77 MiB with the default 50 MB upload limit).
  - WordPress import analysis and execution: 256 MiB.
  - OAuth token, client registration and consent, theme preview, and the AI Search snippet endpoint in `@emdash-cms/cloudflare`: 10 MiB.
  
  These limits are fixed and cannot be changed in configuration; only the MCP and media limits follow `maxUploadSize`. A WordPress site whose export is larger than 256 MiB can be imported with the EmDash Exporter plugin instead of a WXR upload.
  
  An oversized body returns `PAYLOAD_TOO_LARGE`, the code JSON routes already used, with status `413`. Endpoints with their own error format keep it: plugin routes return `INVALID_PLUGIN_REQUEST`, media provider uploads `FILE_TOO_LARGE`, site import manifests `TRANSFER_LIMIT_EXCEEDED`, the OAuth token and client registration endpoints an OAuth error (`invalid_request` and `invalid_client_metadata`), the OAuth consent form an error page, the MCP endpoint a JSON-RPC error, and the AI Search snippet endpoint `{ "success": false, "error": "Request body too large" }`.

- [#5461](https://github.com/emdash-cms/emdash/pull/5461) [`ddfc196`](https://github.com/emdash-cms/emdash/commit/ddfc1968594f7f43ea0e8d21f7136d267c7ff0e0) Thanks [@emdash-autofix](https://github.com/apps/emdash-autofix)! - Fixes missing user attribution in `@emdash-cms/plugin-audit-log`: `delete` (trash and permanent) and `media:upload` entries now record the `userId` of the user who made the change, like create and update entries already do. Upload attribution also covers replacing an existing media file.
  
  Plugin hooks `content:beforeDelete`, `content:afterDelete`, `content:afterPublish`, `content:afterUnpublish`, `content:afterRestore`, `content:afterSchedule`, `content:afterUnschedule`, and `media:afterUpload` now receive an optional `event.actor` (`{ id, role, source? }`) when an authenticated user triggers the action through the REST API or MCP. Scheduled, imported, and other internal actions omit it.

- [#5458](https://github.com/emdash-cms/emdash/pull/5458) [`38e5ce6`](https://github.com/emdash-cms/emdash/commit/38e5ce6bf0ce8e6d90862d10ee03c5fc4d823cfc) Thanks [@emdash-autofix](https://github.com/apps/emdash-autofix)! - Reduces database reads on public pages by loading taxonomy term lists only when a page requests them, rather than prefetching every taxonomy on HTML navigations. Assigning or removing terms from entries now preserves cached count-free term lists; term edits still refresh those lists, and assignment-dependent counts and entry terms still refresh on assignment changes. `getTaxonomyTerms()` continues to return complete lists. No migration or configuration change is required.
  
  For rolling deployments, complete the upgrade before editing taxonomy terms: older instances cannot invalidate the new list cache on upgraded instances, so those edits may take up to the configured object-cache TTL to appear. See the [rolling-deployment freshness guidance](https://docs.emdashcms.com/deployment/object-cache/#rolling-deployments).

- [#5356](https://github.com/emdash-cms/emdash/pull/5356) [`87e7446`](https://github.com/emdash-cms/emdash/commit/87e7446ccd94986bc47f84cbd03f17c09788e78e) Thanks [@emdash-autofix](https://github.com/apps/emdash-autofix)! - Fixes broken images on image-heavy Node pages when the image transform queue fills up. For media served through `/_emdash/api/media/file/…`, the `/_image` endpoint streams the stored original instead of returning 503 for overflow requests, without caching it as the requested rendition. Transform concurrency limits and overload responses for remote images, `publicUrl` media, and bundled assets are unchanged.

- [#5498](https://github.com/emdash-cms/emdash/pull/5498) [`5b8f9f8`](https://github.com/emdash-cms/emdash/commit/5b8f9f80e3ca4e55094514aacc9abfcb13b6877e) Thanks [@swissky](https://github.com/swissky)! - Fixes `emdash doctor`, `emdash export-seed`, and the Vite dev watcher for Cloudflare sites using `cloudflare.config.ts` and `.cloudflare/` local state (such as projects on `@astrojs/cloudflare` 15):
  
  - `emdash doctor` inspects `cloudflare.config.ts` (requires `@cloudflare/config` in the project, defaulting to `production` mode with an optional `--cloudflare-mode <name>` override) and prints `cloudflare.config.ts`-formatted fixes for missing Worker entrypoints and Cron Triggers.
  - `emdash export-seed` discovers local D1 SQLite files in `.cloudflare/state/v3/d1/miniflare-D1DatabaseObject` alongside `.wrangler/state/v3/d1/miniflare-D1DatabaseObject`. If local D1 SQLite files exist in both directories, `emdash export-seed` stops and lists both paths so you can select one explicitly with `--database <path>`.
  - The Astro integration ignores `**/.cloudflare/**` in Vite's dev file watcher alongside `**/.wrangler/**`.

- [#5498](https://github.com/emdash-cms/emdash/pull/5498) [`5b8f9f8`](https://github.com/emdash-cms/emdash/commit/5b8f9f80e3ca4e55094514aacc9abfcb13b6877e) Thanks [@swissky](https://github.com/swissky)! - Fixes D1 deployment migration target resolution for sites configured with `cloudflare.config.ts` (such as projects on `@astrojs/cloudflare` 15). `emdash migrate` now accepts `--cloudflare-config <path>` and `--cloudflare-mode <name>` (defaulting to `production`) alongside existing Wrangler config support, and `@emdash-cms/cloudflare` reads D1 bindings and `accountId` from the Cloudflare config file. Config-only targeting requires a database UUID (`id`) on the D1 binding in `cloudflare.config.ts`; otherwise pass `--d1 <database-uuid>` explicitly.

- [#5367](https://github.com/emdash-cms/emdash/pull/5367) [`f886a73`](https://github.com/emdash-cms/emdash/commit/f886a735d3a6037491de5084cff52fbff826d934) Thanks [@ascorbic](https://github.com/ascorbic)! - Updates the EmDash integration to inject only the routes that apply to the site's configuration. A request to a route that is not injected gets the same response as any other unknown path: usually 404, or the sign-in requirement first where the path is under an authenticated prefix.
  
  - Builds no longer contain the development endpoints `/_emdash/api/typegen`, `/_emdash/api/setup/dev-bypass`, `/_emdash/api/auth/dev-bypass`, `/_emdash/api/setup/dev-reset` and `/_emdash/api/dev/emails`. They now exist only under `astro dev`. In a build, a signed-in request to one now gets 404 instead of 403.
  - Sites that set `auth` (for example Cloudflare Access) no longer have `/_emdash/api/setup/admin` and `/_emdash/api/setup/admin/verify` in their builds. Those sites create the first admin when the provider signs someone in, and both routes already answered `NOT_SUPPORTED`.
  - Sites that do not set `marketplace` no longer have the deprecated marketplace browse, detail, icon, install and theme endpoints under `/_emdash/api/admin/plugins/marketplace` and `/_emdash/api/admin/themes/marketplace`. A signed-in request to one now gets 404 instead of `MARKETPLACE_NOT_CONFIGURED`. Updating and uninstalling installed plugins is unchanged.
  - Once a server process has seen that setup is complete, which happens on the first admin page load or setup status check, `POST /_emdash/api/setup`, `/_emdash/api/setup/admin` and `/_emdash/api/setup/admin/verify` answer 404 instead of an "already complete" error. `/_emdash/api/setup/status` still answers. If setup is marked complete but the site has no users, the admin step stays available so the wizard can create one, and the routes reopen if a later check finds setup incomplete.
  
  Two development checks now also require `astro dev`, not only `import.meta.env.DEV`: the setup wizard's use of the loopback request origin as the site URL, and the registry artifact proxy's acceptance of `http://localhost` artifact URLs. On Node.js, a build made with `NODE_ENV` other than `production` now needs `siteUrl` in the integration config, or the `EMDASH_SITE_URL` or `SITE_URL` environment variable, to run setup. On Cloudflare Workers, setup still uses the request's HTTPS origin when none of these is set.
  
  If a script or test calls one of the development endpoints, run it against `astro dev`. If you still have plugins installed from the legacy marketplace, keep `marketplace` set until you replace or uninstall them.

- [#5313](https://github.com/emdash-cms/emdash/pull/5313) [`ec5694c`](https://github.com/emdash-cms/emdash/commit/ec5694c4ea33df3ce1354ca2284684ce1b49a0a7) Thanks [@angristan](https://github.com/angristan)! - Improves cold-start latency on Cloudflare D1 sites with read replication: new Worker isolates now read startup state from the nearest D1 read replica under `session: "auto"` instead of always routing to the primary. Under `session: "auto"`, an isolate can load plugin status, hook selections, and setup flags from a slightly lagging replica for its lifetime; use `session: "primary-first"` if startup state must come from the primary. Post-migration retries and post-seed refreshes still read from the primary.

- [#5391](https://github.com/emdash-cms/emdash/pull/5391) [`9abde36`](https://github.com/emdash-cms/emdash/commit/9abde369d876e19d1e8b4e757c7129d866f79fde) Thanks [@swissky](https://github.com/swissky)! - Reduces server chunk hash churn across unchanged Astro rebuilds, keeps admin locale UI and server translation modules off the Cloudflare Worker startup path, and loads visual editing toolbar translations on demand in request middleware only when inserting a new server toolbar.

- [#5496](https://github.com/emdash-cms/emdash/pull/5496) [`a2b95e9`](https://github.com/emdash-cms/emdash/commit/a2b95e937f75addd89456138b492161f71e966ef) Thanks [@swissky](https://github.com/swissky)! - Reduces Astro server bundle size for sites using `emdash/ui` components or EmDash's built-in `.astro` routes by deduplicating shared runtime modules during `astro build`.

- [#5357](https://github.com/emdash-cms/emdash/pull/5357) [`7615e5f`](https://github.com/emdash-cms/emdash/commit/7615e5f5e609d75ba10f3d83a8bc10fe81e376d9) Thanks [@emdash-autofix](https://github.com/apps/emdash-autofix)! - Fixes `<PortableText components>` mark and inline component overrides being dropped inside multi-paragraph blockquotes and tables, and preserves component overrides in Columns and Cover content. Table cells also apply the site's block-style overrides. `<WidgetArea>` accepts a `components` prop to apply the same overrides to content widgets.

- [#5371](https://github.com/emdash-cms/emdash/pull/5371) [`96ade76`](https://github.com/emdash-cms/emdash/commit/96ade76f870f5d828685122d09469735f38afb13) Thanks [@ascorbic](https://github.com/ascorbic)! - Fixes framing and caching headers on responses EmDash serves, so its own pages and API cannot be framed, and a response that depends on who is signed in is not stored by a shared cache.
  
  #### Framing under `/_emdash/`
  
  Responses under `/_emdash/` (the admin, the API, the OAuth consent page, and plugin routes) now send `frame-ancestors 'none'` in their Content-Security-Policy and `X-Frame-Options: DENY`. This now also covers public API routes, plugin routes, and the admin under `astro dev`, which could previously be framed by the same origin or, with a route's own policy, by any origin. A `frame-ancestors` directive a route sets is replaced with `'none'`.
  
  Media files served from `/_emdash/api/media/file/` keep the framing headers they had. Your site's own pages are unchanged: they get `X-Frame-Options: SAMEORIGIN` when they send no Content-Security-Policy, as before.
  
  #### Content-Security-Policy on admin responses
  
  Admin and API responses that sandbox themselves, such as plugin registry artifacts, marketplace images, and media asset downloads, now keep their own `sandbox` policy instead of having it replaced by the admin policy.
  
  A response that sends `X-Content-Type-Options` with a value other than `nosniff` now gets `nosniff`.
  
  #### Caching
  
  A response is now sent with `Cache-Control: private, no-store`, without `CDN-Cache-Control` or similar shared-cache headers, when it could otherwise be stored by a shared cache and either:
  
  - the request is signed in, through a session, an API or OAuth token, or an external auth provider; or
  - EmDash sets or clears its session, sign-in, setup, preview, or playground cookie on it.
  
  This applies to every path, including the image endpoint and media files when a response there sets one of these cookies, and to the playground and preview responses from `@emdash-cms/cloudflare`. A response that already sends an unqualified `private`, or `no-store`, keeps its own `Cache-Control`; a field-qualified `private="…"` does not count. For signed-in requests that set no EmDash cookie, the image endpoint, `/_emdash/api/media/file/`, and the OAuth consent page's versioned script keep their caching, because those bytes are the same for every visitor. Pages rendered with draft access, in edit mode or with a preview link, are sent `private, no-store` as before.
  
  Signed-in editors and API clients are affected: their responses are no longer stored by browsers or CDNs that follow `Cache-Control`. Anonymous visitors see no change, including on pages where your site sets its own cookies.

- [#5388](https://github.com/emdash-cms/emdash/pull/5388) [`1e8c865`](https://github.com/emdash-cms/emdash/commit/1e8c865e9b6c3e69d36c6c7c16283c5491ffe914) Thanks [@ascorbic](https://github.com/ascorbic)! - Updates outbound HTTP requests made by the server so they follow one set of address, redirect and size rules. This covers:
  
  - plugin HTTP access
  - WordPress and seed imports
  - the plugin registry and marketplace
  - update checks
  - Turnstile verification
  - custom-domain checks
  - remote images
  - AT Protocol sign-in
  - the Cloudflare Images, Stream, D1, Access and preview integrations
  - the forms and AI Search plugins
  - the Bluesky embed
  
  #### Addresses
  
  URLs that come from content, plugins, publishers or other sites must reach a public address. Loopback, private, link-local and other non-public addresses are refused, as imports and plugin HTTP access already did.
  
  Names ending in `.localhost`, `.local` or `.internal` are now refused for these URLs even when they resolve to a public address. So are `localhost.localdomain`, `ip6-localhost` and `ip6-loopback`.
  
  URLs you configure yourself keep working on private and loopback addresses. These include a marketplace, a registry aggregator, an S3 or image endpoint, and a Cloudflare Access team domain.
  
  Under `astro dev`, AT Protocol sign-in and the Cloudflare preview source may also reach loopback addresses, so a local PDS keeps working.
  
  When the forms plugin cannot load a form definition in-process, it requests it from the site's configured origin (`siteUrl`, `EMDASH_SITE_URL` or `SITE_URL`). With no configured origin it uses the page's request URL, which must then reach a public address. Plugins can read the same origin with the new `getConfiguredSiteOrigin(locals)` from `emdash/plugin-utils`.
  
  #### Plugin host allowlists
  
  An `allowedHosts` entry now allows a host only when it is a hostname, an IP address, `*.` followed by a hostname, or `*`. A malformed entry matches no host instead of being reduced to a pattern; previously `*.` was read as `*` and allowed every host. This includes entries with a scheme, path, port or whitespace, and an empty entry. Manifests with such entries still load, and their valid entries keep working. To keep a host reachable, list it as a bare hostname, such as `api.example.com`. The same rule decides which image hosts a sandboxed plugin's Block Kit pages and widgets may load.
  
  #### Redirects
  
  - **Checks on every hop.** Every redirect target gets the same checks as the first URL.
  - **Fixed service hosts.** Requests to a fixed service host must stay on that host's origin when redirected. These are the npm registry, Turnstile, the Cloudflare API, the DNS-over-HTTPS resolver, the PLC directory and Bluesky's oEmbed endpoint.
  - **Credentials.** `Authorization`, `Cookie` and `Proxy-Authorization` are dropped when a redirect changes origin.
  - **Method changes.** A 303 response, or a 301 or 302 after a POST, continues as a GET without the body.
  
  #### Connections on Node.js
  
  On Node.js, a request to a public host connects only to the addresses that passed the checks. Another address is tried only when the connection could not be opened, never after the request was sent. Each address gets 10 seconds to connect.
  
  When Node.js sends `fetch` through a forward proxy, requests keep going through the proxy, with the address check before each request. This covers `NODE_USE_ENV_PROXY=1` or `--use-env-proxy` with `HTTPS_PROXY` or `HTTP_PROXY` set, and a proxy dispatcher installed with undici's `setGlobalDispatcher`.
  
  Hosts that `NO_PROXY` sends around the proxy are still checked, but the connection is not limited to the checked addresses. A global dispatcher that is a plain undici `Agent`, for example one with its own CA certificates, is not detected, and requests to public hosts open their own connections without its settings.
  
  Requests that did not check addresses before now use the operating system's DNS resolver for the check. These are AT Protocol sign-in, Stream uploads and the preview source. The others keep using DNS over HTTPS. Through a proxy, the operating system's answer is still checked, and a name that does not resolve locally is left for the proxy to resolve. On Cloudflare Workers, every address check is a DNS-over-HTTPS lookup: two subrequests per request and per redirect.
  
  #### Limits
  
  Requests that already had limits keep them. Requests that had none now get these defaults:
  
  | Limit                 | Default    |
  | --------------------- | ---------- |
  | Redirects followed    | 20         |
  | Response body size    | 1 GiB      |
  | Total time, with body | 15 minutes |
  
  These requests have their own limits:
  
  - **Imports:** at most 5 redirects, as before.
  - **Cloudflare Stream uploads:** no time limit, as before.
  - **Marketplace catalogue and download requests:** no time limit, as before. Marketplace install reports get the 15-minute default.
  
  On Node.js, a response whose `Content-Encoding` lists more than five codings is refused, as `fetch` refuses it.
  
  Plain `http://` URLs keep working wherever they worked before. No new configuration is needed.
  
  #### Package requirements
  
  `@emdash-cms/auth-atproto`, `@emdash-cms/plugin-forms`, `@emdash-cms/plugin-ai-search` and `@emdash-cms/plugin-embeds` now require `emdash` 1.8.0 or later. Upgrade `emdash` together with them.

- [#4725](https://github.com/emdash-cms/emdash/pull/4725) [`af5e724`](https://github.com/emdash-cms/emdash/commit/af5e724bce1c1863b14b054856a6ff661988374d) Thanks [@emdash-autofix](https://github.com/apps/emdash-autofix)! - Fixes sandboxed plugins on Cloudflare to use the site's configured D1, Hyperdrive, or Durable Objects SQL database instead of always using the `DB` D1 binding. Sandboxed plugins now work on Hyperdrive deployments, reading and writing the same database as the rest of the site without reusing connections across events.
  
  Updates `@emdash-cms/plugin-test` so the workerd test host supplies the database adapter required by sandbox bridge calls.

- [#5394](https://github.com/emdash-cms/emdash/pull/5394) [`50d8960`](https://github.com/emdash-cms/emdash/commit/50d8960380905ceae770f2a7794d2add535e9a54) Thanks [@emdash-autofix](https://github.com/apps/emdash-autofix)! - Fixes broken sharing and sitemap images when a completed upload's media ID is saved as `seo.image` through REST, MCP, or plugins. Saves now resolve ready media IDs to storage-key URLs. Existing published entries are not repaired automatically; resave their media ID to convert it to a URL. Pending or failed upload IDs, unknown IDs, and legacy storage keys remain unchanged. Complete an upload before saving its SEO image, or resave the ID after confirmation, so SEO never captures a temporary upload key.

- [#5406](https://github.com/emdash-cms/emdash/pull/5406) [`3c0fd4a`](https://github.com/emdash-cms/emdash/commit/3c0fd4aa25da31cf0abbd9b0592383678aeb6458) Thanks [@swissky](https://github.com/swissky)! - Reduces the server-side bundle for the EmDash admin page by excluding client-only UI and locale provider modules that translation loading does not need.

- [#5373](https://github.com/emdash-cms/emdash/pull/5373) [`9621d81`](https://github.com/emdash-cms/emdash/commit/9621d81418f9a071c589d7934d2ce248814f4249) Thanks [@emdash-autofix](https://github.com/apps/emdash-autofix)! - Fixes slug-only updates through the content API and MCP bypassing draft revisions and save hooks. In collections with revisions, slug changes now leave the live URL and redirects unchanged until publication. API clients and MCP agents must publish after saving to move the URL; the PUT response's `item.slug` remains the live slug, and conflicting slugs are rejected at publish time.
  
  Slug-only REST and MCP saves now run `content:beforeSave` in every collection with an empty `content` object; the submitted slug itself is not part of that hook's field patch. Collections without revisions still update the slug immediately after save hooks run.
  
  In revision-enabled collections, explicit `slug: null` updates also stay in the draft until publication. Publishing clears the slug for non-routable collections and rejects a cleared slug for routable collections, rather than silently ignoring it.
  
  This also applies to drafts that already contain a staged null slug before upgrading. To retain the current slug, save it explicitly before publishing. Scheduled publication refuses a cleared slug in a routable collection and clears its schedule; save a valid slug and schedule the entry again.

- [#5463](https://github.com/emdash-cms/emdash/pull/5463) [`41bbeae`](https://github.com/emdash-cms/emdash/commit/41bbeae6ccece1a3280e0d7858a3a4c9fca5482a) Thanks [@emdash-autofix](https://github.com/apps/emdash-autofix)! - Fixes search result snippets to highlight matches in the most relevant searchable field instead of always repeating the first field, usually the title.

- [#5371](https://github.com/emdash-cms/emdash/pull/5371) [`96ade76`](https://github.com/emdash-cms/emdash/commit/96ade76f870f5d828685122d09469735f38afb13) Thanks [@ascorbic](https://github.com/ascorbic)! - Renames sign-in, setup, preview, and playground cookies with the `__Host-` prefix, which browsers accept only with `Secure`, `Path=/`, and no `Domain`, so a sibling subdomain or a plain-HTTP response cannot set or replace a cookie under the new name:
  
  | Cookie                                | Old name                                  | New name                                                | Renamed when                                                                                                 |
  | ------------------------------------- | ----------------------------------------- | ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
  | Session                               | `astro-session`                           | `__Host-astro-session`                                  | In a production build. Astro already marks this cookie `Secure` there. Under `astro dev` it keeps its name.  |
  | OAuth sign-in state                   | `emdash_oauth_state_*`                    | `__Host-emdash_oauth_state_*`                           | `siteUrl`, `EMDASH_SITE_URL`, or `SITE_URL` is `https://`, or none is set and the request URL is `https://`. |
  | Setup nonce                           | `emdash_setup_nonce`                      | `__Host-emdash_setup_nonce`                             | As for OAuth sign-in state.                                                                                  |
  | Preview (`@emdash-cms/cloudflare`)    | `emdash_preview`, `emdash_preview_params` | `__Host-emdash_preview`, `__Host-emdash_preview_params` | The request URL is `https://`.                                                                               |
  | Playground (`@emdash-cms/cloudflare`) | `emdash_playground`                       | `__Host-emdash_playground`                              | The request URL is `https://`.                                                                               |
  
  Otherwise each cookie keeps its old name. Behind a proxy that terminates TLS, set `siteUrl` so the OAuth and setup cookies get the `__Host-` name. The WordPress import cookies (`emdash_wp_auth`, `emdash_wp_auth_state`) are unchanged.
  
  The session cookie keeps its name if your Astro config sets `session.cookie` to a name, a `domain`, a `path` other than `/`, or `secure: false`. A custom preview `cookieName` gets the prefix too. The OAuth and setup cookies now use `Path=/` instead of a path under `/_emdash/` when renamed. The preview params cookie is now `HttpOnly`.
  
  Nobody is signed out by upgrading. On the first request after the upgrade, a browser holding only `astro-session` gets the same session under `__Host-astro-session`, and its `astro-session` cookie is left in place. Signing out clears both. A sign-in or setup started before the upgrade finishes after it.
  
  In this release EmDash still reads the old names when the browser has no `__Host-` cookie, and copies an old `astro-session` to the new name, so a sibling subdomain that can set cookies for your domain can still set the old names. The next minor release stops reading the old names; from then on, only a cookie under the `__Host-` name is accepted.
  
  #### Rolling back
  
  If you roll back to the previous version, sessions that existed before the upgrade keep working, because the browser still holds `astro-session`. Users who first signed in after the upgrade hold only `__Host-astro-session`, which the previous version does not read, so they must sign in again.
  
  #### What should I do?
  
  Update anything that matches these cookies by name, such as a CDN cache bypass rule, a WAF rule, a reverse proxy, or a test, so it also matches `__Host-astro-session`, `__Host-emdash_oauth_state_*`, `__Host-emdash_setup_nonce`, `__Host-emdash_preview`, `__Host-emdash_preview_params`, and `__Host-emdash_playground`.

- [#5418](https://github.com/emdash-cms/emdash/pull/5418) [`cb2fd26`](https://github.com/emdash-cms/emdash/commit/cb2fd269ec40de608a6e843239f310d245e98059) Thanks [@swissky](https://github.com/swissky)! - Removes the `emdash` server dependency on `@emdash-cms/admin/api-path` by moving the shared URL path encoding helpers into `@emdash-cms/internal-utils/api-path`, reducing cross-package coupling during server and Cloudflare Workers bundling. Existing imports from `@emdash-cms/admin/api-path` and `emdash/internal/api-path` continue to work unchanged.

- [#5398](https://github.com/emdash-cms/emdash/pull/5398) [`4edcd6b`](https://github.com/emdash-cms/emdash/commit/4edcd6b07083c6479f1bb741c46e696e312eac08) Thanks [@emdash-autofix](https://github.com/apps/emdash-autofix)! - Fixes `emdash export-seed` failing to find the local database in Cloudflare starter projects. When `--database` is omitted and `data.db` is absent, the command uses the single SQLite database in Wrangler's default local D1 storage directory. If multiple databases exist, it lists their paths and asks you to select one with `--database`.

- [#5083](https://github.com/emdash-cms/emdash/pull/5083) [`5f5f48c`](https://github.com/emdash-cms/emdash/commit/5f5f48cf04d98b307e7079caecccd925e6a7d3eb) Thanks [@SantiagoSM2000](https://github.com/SantiagoSM2000)! - Fixes the admin boot loader and initial page title to render in the active admin locale instead of hardcoded English before the React app hydrates.

- [#5471](https://github.com/emdash-cms/emdash/pull/5471) [`043a0e6`](https://github.com/emdash-cms/emdash/commit/043a0e6453ad0c108c4ac829b61738f1249e3a3c) Thanks [@mvvmm](https://github.com/mvvmm)! - Adds an opt-in `dark_action_id` option to the Block Kit `media_picker` element (`mediaPicker("logo", "Logo", { darkActionId: "logo_dark" })`), so editors can add a dark mode image to a picked image in a plugin's Portable Text block. Setting `dark_action_id` enables the dark mode variant slot and stores the variant's URL beside the primary value under that key, so existing values stay plain URL strings and existing plugins can keep their own key names. Render both with `<Image image={node.logo} darkVariant={node.logo_dark} />`.

- [#5110](https://github.com/emdash-cms/emdash/pull/5110) [`49afadb`](https://github.com/emdash-cms/emdash/commit/49afadba7e666925daeb3a7571fd3167944df792) Thanks [@jahands](https://github.com/jahands)! - Fixes saving or publishing an entry on PostgreSQL sometimes failing with "Failed to update content" or "Failed to publish content" because of a database deadlock, when media usage tracking was processing that entry at the same time.

- [#5462](https://github.com/emdash-cms/emdash/pull/5462) [`94e66fd`](https://github.com/emdash-cms/emdash/commit/94e66fd77ad20e64c56aea32c9f9465b453e7b7f) Thanks [@emdash-autofix](https://github.com/apps/emdash-autofix)! - Improves `getEmDashCollection` performance when `where` combines taxonomy and content-field filters, avoiding a full collection scan for selective terms. When several taxonomy filters have the same estimated size, the order of keys in `where` no longer changes which taxonomy is looked up first.

- [#5315](https://github.com/emdash-cms/emdash/pull/5315) [`9c000ae`](https://github.com/emdash-cms/emdash/commit/9c000ae96d8f860291259d400cc5945d7013b39c) Thanks [@afonsojramos](https://github.com/afonsojramos)! - Fixes `/_image` requests on Node for EmDash media and fetched remote images failing with a 500 error when `position` is a value sharp does not recognise, such as `top left` (sharp spells it `left top`). The image is now cropped from the centre instead.

- [#5370](https://github.com/emdash-cms/emdash/pull/5370) [`ee10b61`](https://github.com/emdash-cms/emdash/commit/ee10b6109883a92629111574f888d2e6dc27df7a) Thanks [@ascorbic](https://github.com/ascorbic)! - Fixes requests from `EmDashClient` and the visual editor for items whose identifiers contain `$ & + , : ; = @`, such as a term slug `c++`. These requests now reach their route unchanged. In the admin, `EmDashClient`, the visual editor and server-side requests, each identifier now fills exactly one path segment and cannot change which route a request addresses. URLs sent to the plugin marketplace and the Cloudflare APIs keep the encoding they already had, and configured delivery domains are used as written.
  
  Some values cannot fill one path segment: an empty value, `.` or `..`, or a value that contains a backslash or a control character. These values are now refused before any request is sent:
  
  - A client call made with such a value throws a `TypeError`.
  - The marketplace icon and thumbnail routes respond with 404.
  - Where the value comes from stored data, no URL is built. Media items returned to plugins have an empty `url`, and the admin shows no media preview, backup or export download, marketplace thumbnail or licence link.
  
  To restore these URLs, upload the affected media files again under plain filenames.
  
  `@emdash-cms/admin` adds these exports for building API paths:
  
  - `apiPath`
  - `pathSegments`
  - `withQuery`
  - the `ApiPath` type
  
  The `apiFetch` it exports, and the `optionsEndpoint` and `verifyEndpoint` props of `PasskeyLogin` and `PasskeyRegistration`, accept an `ApiPath` as well as a string.
  
  A route still receives an encoded `/`, `?` or `#` in an identifier as `%2F`, `%3F` or `%23`. Items whose identifiers contain those characters, such as scoped plugin IDs like `@scope/name`, are still not found.

- [#5320](https://github.com/emdash-cms/emdash/pull/5320) [`8477a59`](https://github.com/emdash-cms/emdash/commit/8477a591bc85a55844d208c19067a21e7bbdc47c) Thanks [@patrickfeeney03](https://github.com/patrickfeeney03)! - Fixes passkey registration, including the first admin's passkey during setup, failing when the browser reports a transport EmDash doesn't know, such as `smart-card` from Chrome on Linux with a YubiKey. Unknown transports are now ignored, as WebAuthn requires.

- [#5385](https://github.com/emdash-cms/emdash/pull/5385) [`469a679`](https://github.com/emdash-cms/emdash/commit/469a6797628a0eff168740192ed1ee5ec4b2f9e7) Thanks [@ascorbic](https://github.com/ascorbic)! - Updates sandboxed plugins so every plugin operation has one implementation, and plugins behave the same on the Cloudflare and workerd runtimes. Plugin content writes now go through the same save path as the admin and REST API on both runtimes.
  
  #### What changes for plugin authors
  
  - `ctx.content.create()` accepts only the collection's fields and `seo` in `data`. `ctx.content.update()` accepts only the collection's fields and `slug`, so it rejects `seo` unless the collection has a field named `seo`. Both methods ignore `author_id` and `primary_byline_id`, which the host sets. Other keys, including `status` and `slug` on create, `authorId` and timestamps, are rejected with a `VALIDATION_ERROR`. Previously `update()` ignored system columns such as `created_at`. To publish, unpublish or schedule an entry, prefer `ctx.content.publish()`, `unpublish()` or `schedule()`, which need the `content:publish` capability.
  - `ctx.content.update()` and `ctx.content.delete()` take an entry's ID. `update()` reports `NOT_FOUND` and `delete()` returns `false` when no entry has that ID.
  - `ctx.content.delete()` runs the `content:beforeDelete` hooks. A handler that returns `false` stops the delete, and `delete()` fails with `DELETE_BLOCKED`. It doesn't run `content:afterDelete`, so a plugin with `content:write` can't trigger other plugins' delete actions, such as removing a syndicated copy or sending a webhook. A delete made from inside a `content:beforeDelete` or `content:afterDelete` handler runs no delete hooks.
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
  
  If a plugin sets `status` through `data` in `ctx.content.create()` or `update()`, save the entry without `status`, then call `ctx.content.publish()`, `unpublish()` or `schedule()` for the state you want. Remove `authorId` and timestamps from `data`. Set an entry's slug with `ctx.content.update()` after creating it, and address entries by ID in `update()` and `delete()`.

- [#5342](https://github.com/emdash-cms/emdash/pull/5342) [`b0cf730`](https://github.com/emdash-cms/emdash/commit/b0cf730a02bb26bd94c9aafa058bdad48737646e) Thanks [@emdash-autofix](https://github.com/apps/emdash-autofix)! - Fixes editing, deleting, and translating taxonomy terms whose slugs contain `/`, `?`, `#`, or literal percent escapes, including terms already saved with these slugs.

- [#4922](https://github.com/emdash-cms/emdash/pull/4922) [`fd8641e`](https://github.com/emdash-cms/emdash/commit/fd8641ec88a7b4371e3074f3ee238174a01cd34b) Thanks [@emdash-autofix](https://github.com/apps/emdash-autofix)! - Fixes the visual-editing toolbar appearing unstyled and unresponsive on sites using Astro's hash-based Content Security Policy. EmDash now registers stable toolbar script and stylesheet hashes when Astro CSP is enabled, and toolbar markup no longer needs inline style attributes. Sites managing their own CSP can allow the toolbar script with a hash that stays stable across sessions and languages for a given EmDash version. Update those hashes when upgrading EmDash.

- [#5055](https://github.com/emdash-cms/emdash/pull/5055) [`00f0b98`](https://github.com/emdash-cms/emdash/commit/00f0b9854eedb240acb54d0f02e29bdea056b491) Thanks [@emdash-autofix](https://github.com/apps/emdash-autofix)! - Fixes unpublished drafts appearing on the last page of the admin content list on SQLite and D1 when a collection uses `dateField: "publishedAt"`. When the admin list or the content API sorts by published date, entries without a publication date now come first in descending order and last in ascending order on every database, matching PostgreSQL. Other sort fields and frontend `getEmDashCollection` ordering are unchanged.
  
  On SQLite and D1, API clients paging with a published-date cursor should discard in-progress cursors and restart from the first page after upgrading, because the position of entries without a publication date has changed.

- [#5434](https://github.com/emdash-cms/emdash/pull/5434) [`9ad5b1a`](https://github.com/emdash-cms/emdash/commit/9ad5b1af5ec7c0e4681d468098d46107eee82577) Thanks [@emdash-autofix](https://github.com/apps/emdash-autofix)! - Fixes LiveSearch and MCP search failing with a SQL parser error on hosted Turso libSQL databases.

- [#5454](https://github.com/emdash-cms/emdash/pull/5454) [`34d59a2`](https://github.com/emdash-cms/emdash/commit/34d59a27073735ed5a00db01d0a61c89d825c2a8) Thanks [@emdash-autofix](https://github.com/apps/emdash-autofix)! - Speeds up `<EmDashHead>` on multilingual sites when plugins provide alternate links for every configured locale (including any Astro locale `codes`) and `x-default`, avoiding redundant database lookups. Partial plugin overrides still receive core-generated links for missing locales.

- [#5324](https://github.com/emdash-cms/emdash/pull/5324) [`61b3faf`](https://github.com/emdash-cms/emdash/commit/61b3faf1a9cd53d78f03b1c18ff4206ea65f707e) Thanks [@Stormster](https://github.com/Stormster)! - Fixes the `<CommentForm>` Name field not offering browser or password-manager autofill until the visitor had filled the Email field. The Name and Email fields now identify themselves as the commenter's name and email address.

- [#5326](https://github.com/emdash-cms/emdash/pull/5326) [`00d46af`](https://github.com/emdash-cms/emdash/commit/00d46af2fcc99c5f31a23cfe2bf3ce337cb61451) Thanks [@emdash-autofix](https://github.com/apps/emdash-autofix)! - Fixes the Vite warning about an unresolved `emdash > sanitize-html > parse5` dependency when starting `astro dev` with the Cloudflare adapter.

- [#5457](https://github.com/emdash-cms/emdash/pull/5457) [`4f42ddf`](https://github.com/emdash-cms/emdash/commit/4f42ddf5028ab8a6666e8b1e408b60b5c1d06128) Thanks [@emdash-autofix](https://github.com/apps/emdash-autofix)! - Reduces database work on cold starts and idle scheduler ticks, especially on Cloudflare Workers with a per-minute Cron Trigger. Migration readiness uses a single indexed lookup instead of counting the full migration history, and plugin storage index checks share one registry read per synchronization pass. Scheduler heartbeats are written at most once every two minutes while retaining the five-minute stale threshold.

- [#5506](https://github.com/emdash-cms/emdash/pull/5506) [`e62917d`](https://github.com/emdash-cms/emdash/commit/e62917daa2bff6a7e252bfb4799b554ffd0992aa) Thanks [@emdash-autofix](https://github.com/apps/emdash-autofix)! - Fixes long-running `emdash site export` attempts failing with `TRANSFER_EXPORT_CONCURRENT_WRITES` when a signed-in editor leaves the visual editing toolbar open, even though no content changes.

- [#5481](https://github.com/emdash-cms/emdash/pull/5481) [`10c22f5`](https://github.com/emdash-cms/emdash/commit/10c22f5a8ebe66649f38597ae70276c16a030e46) Thanks [@khoinguyenpham04](https://github.com/khoinguyenpham04)! - Fixes content saves accepting media of any type in a repeater `image` sub-field that sets `validation.allowedMimeTypes`, including repeaters inside block types. A save that submits such a sub-field now checks its image, and the image's dark mode variant, against that list. It fails with `INVALID_MIME_FOR_FIELD` when either one is a disallowed type, a deleted media item, or an external URL without a known type. Replace or clear the image or its dark mode variant to save it. If a save fails on a dark mode variant the editor no longer shows, switch the sub-field's `darkVariant` option back on to replace or remove it.

- [#5268](https://github.com/emdash-cms/emdash/pull/5268) [`3bf3168`](https://github.com/emdash-cms/emdash/commit/3bf3168b361fadb28acd405e30941de03e16747f) Thanks [@emdash-autofix](https://github.com/apps/emdash-autofix)! - Fixes `emdash export-seed` dropping translation links between taxonomy terms in different locales, so seeding an export preserves their shared translation groups.

- [#5210](https://github.com/emdash-cms/emdash/pull/5210) [`90d78bd`](https://github.com/emdash-cms/emdash/commit/90d78bd248ea0772500ae49741efb62509d403a7) Thanks [@emdash-autofix](https://github.com/apps/emdash-autofix)! - Fixes `emdash seed` storing content that violates collection field rules, and makes `emdash seed --validate` reject violations against collections declared in the seed. Errors now identify entry and field paths for invalid types, required values, ranges, select options, and unknown fields.
  
  - Programmatic `validateSeed()` now checks content field values by default. Call `validateSeed(seed, { validateContent: false })` for the previous structural-only checks. Application already performs its own database-aware validation, so a separate `validateSeed()` pre-check is unnecessary for schema-only application or partial updates. Standalone validation still needs collection definitions in the seed to check content-only entries.
  - When content is included, `applySeed()` checks it against the effective database and seed field definitions before writing seed data. The setup wizard and development setup bypass reject invalid included sample content with HTTP 400 `INVALID_SEED` and field paths rather than inserting it. Schema-only seeding and environment type generation ignore excluded sample content, and updates to existing entries may still omit required fields that are not being changed.
  - Development setup bypass now reports structurally invalid seeds instead of silently skipping them and creating a session.
  
  Correct invalid values in existing seeds before reapplying them. New seed translations must include required non-translatable values too: unlike runtime translation creation, seeding does not inherit these values from the source entry.

- [#5359](https://github.com/emdash-cms/emdash/pull/5359) [`c7cc0ac`](https://github.com/emdash-cms/emdash/commit/c7cc0aca9a821fb85df52320477b4252089c47e4) Thanks [@khoinguyenpham04](https://github.com/khoinguyenpham04)! - Fixes `emdash export-seed` and seed apply dropping an image's dark mode variant. Exported seeds now carry the variant as a `darkVariant` `$media` reference next to the image's `$media`, and applying a seed restores it with the primary image. This covers image fields, repeater image sub-fields, and image fields in blocks.

- [#5489](https://github.com/emdash-cms/emdash/pull/5489) [`6d70f02`](https://github.com/emdash-cms/emdash/commit/6d70f02f3adf0ecc7aba96beabfbbd6de6ab5b3a) Thanks [@swissky](https://github.com/swissky)! - Reduces the server bundle size of EmDash sites by stopping SSR builds from bundling all full admin UI locale catalogs (net reduction of about 9.2 MiB raw / 3.0 MiB gzipped in the Cloudflare demo) and adds `loadServerMessages()` to `@emdash-cms/admin/locales/server` to load compact per-locale catalogs containing only server-rendered strings (admin loading shell, visual editing toolbar, and system emails).
  
  - `loadVisualEditingToolbarLabels()` and the `@emdash-cms/admin/locales/emails` helpers now load the compact server catalogs instead of the full admin UI catalog, and `admin.locales` filters those server catalogs as well.
  - The admin UI now loads its active full translation catalog in the browser on open instead of receiving a serialized catalog in the admin page HTML. If both the requested and English fallback catalogs fail to load, or plugin admin modules fail to load, the admin shows a localized message with a reload button instead of hanging on the boot loader.

- [#5363](https://github.com/emdash-cms/emdash/pull/5363) [`1cc3b1f`](https://github.com/emdash-cms/emdash/commit/1cc3b1f73fcd006729ddb211c7bd8a79527c5344) Thanks [@ascorbic](https://github.com/ascorbic)! - Updates the Cloudflare and workerd sandbox bridges to check plugin capabilities in one place. No change for plugins: the same calls are allowed or refused, with the same error messages.

- [#5475](https://github.com/emdash-cms/emdash/pull/5475) [`f958d5b`](https://github.com/emdash-cms/emdash/commit/f958d5ba6ac5a2b681a84a0ffddfd7a6e9d8c3b3) Thanks [@swissky](https://github.com/swissky)! - Fixes Astro server island requests being intercepted by catch-all EmDash redirect rules or logged as 404s. Redirect matching and 404 logging now skip Astro's internal server islands route (`/_server-islands/[name]` by default, or the custom route resolved from `serverIslands.routePrefix`).

- [#5065](https://github.com/emdash-cms/emdash/pull/5065) [`e3be8d4`](https://github.com/emdash-cms/emdash/commit/e3be8d4bd63c05363ccf267c67077c4c749ba7e1) Thanks [@emdash-autofix](https://github.com/apps/emdash-autofix)! - Fixes new automatic slug-change redirects on sites with an Astro `base`, so the old URL returns a 301 to the new URL under the same base path. Existing rules and manually entered redirect paths are unchanged; edit any previously generated base-free rules to include the base in both paths.

- [#5340](https://github.com/emdash-cms/emdash/pull/5340) [`3d08b1a`](https://github.com/emdash-cms/emdash/commit/3d08b1a8b685526fb1c73efd689940d4a762bb22) Thanks [@emdash-autofix](https://github.com/apps/emdash-autofix)! - Fixes `PUT /_emdash/api/admin/bylines/:id` clearing the bio, avatar, website, and linked user when those fields are omitted. Partial updates now preserve existing values; send an explicit `null` to clear a field.

- [#5371](https://github.com/emdash-cms/emdash/pull/5371) [`96ade76`](https://github.com/emdash-cms/emdash/commit/96ade76f870f5d828685122d09469735f38afb13) Thanks [@ascorbic](https://github.com/ascorbic)! - Fixes page metadata from `<EmDashHead>` (SEO panel URLs, the default social image, JSON-LD site identifiers) using the address the request was sent to on a site with `siteUrl`, `EMDASH_SITE_URL`, or `SITE_URL` set. The order is otherwise unchanged: a `siteUrl` passed to `createPublicPageContext()` and the **Site URL** in **Settings > General** still come first, and a site with no configured origin still falls back to the request's address.
  
  No other URL changes. Auth, OAuth and MCP discovery, passkeys, and the cross-origin checks on form and API requests still use `siteUrl` or its environment variables, otherwise the request's address; the **Site URL** does not change them. Emails, `ctx.site.url`, sitemaps, and `robots.txt` keep their existing order.

- [#4860](https://github.com/emdash-cms/emdash/pull/4860) [`d71eaa7`](https://github.com/emdash-cms/emdash/commit/d71eaa717bb37e35e536847c67a29c4d2915ec56) Thanks [@swissky](https://github.com/swissky)! - Fixes `Image` from `emdash/ui` and the Portable Text image and gallery blocks so SVG media without `formats` renders as a plain `<img>` with the original media URL. On Astro 6.4 and later, each SVG previously got a `srcset` of `/_image` URLs, one per width, that all returned the same unchanged SVG file, so browsers and caches fetched it under several URLs. SVGs rendered with `formats` are still sent to the image service.

- [#5369](https://github.com/emdash-cms/emdash/pull/5369) [`e4e98b1`](https://github.com/emdash-cms/emdash/commit/e4e98b18d316441ca87389e91ad62cb172d8f844) Thanks [@emdash-autofix](https://github.com/apps/emdash-autofix)! - Fixes revision listing by content slug in MCP `revision_list` and `GET /_emdash/api/content/{collection}/{id}/revisions`. Both accept an optional `locale` to select a translated entry. An unknown entry ID or slug, or an ID from another collection, now returns `NOT_FOUND` (HTTP 404 for REST) instead of an empty history; an existing entry with no revisions still returns an empty list.

- [#5137](https://github.com/emdash-cms/emdash/pull/5137) [`051e61a`](https://github.com/emdash-cms/emdash/commit/051e61a5360ace233e262efcdc5626836027c185) Thanks [@emdash-autofix](https://github.com/apps/emdash-autofix)! - Fixes redirect rules dropping request query strings, preserving campaign parameters such as `utm_source` and `gclid` on short and legacy URLs. Request parameters are passed through before any destination fragment unless the destination specifies its own query string (including an empty `?`), which takes precedence without merging. To discard incoming parameters for a rule, end its destination path with `?` before any fragment. With Astro's `memoryCache()`, redirect responses opt out of route caching because its default keys omit tracking parameters. Other providers, including Cloudflare, retain redirect response caching; their cache keys (including Cloudflare zone cache-key settings) must distinguish full query strings to avoid sharing visitors' parameters. Terminal 410 and 451 responses remain unchanged.

- [#5455](https://github.com/emdash-cms/emdash/pull/5455) [`7f584d9`](https://github.com/emdash-cms/emdash/commit/7f584d9987a299c6614aea604123ed31006afe8b) Thanks [@emdash-autofix](https://github.com/apps/emdash-autofix)! - Adds `emdash/ui/hooks` for importing `EmDashHead`, `EmDashBodyStart`, and `EmDashBodyEnd` in layouts without pulling in the Portable Text stylesheet. Change hook-only imports from `emdash/ui` to `emdash/ui/hooks`; existing imports remain supported. Continue importing content renderers such as `PortableText` from `emdash/ui` where needed.

- [#5024](https://github.com/emdash-cms/emdash/pull/5024) [`21f2667`](https://github.com/emdash-cms/emdash/commit/21f2667a8d4d4d3189076b5f8668b4a9638955b7) Thanks [@emdash-autofix](https://github.com/apps/emdash-autofix)! - Fixes media usage indexing on large D1 sites reading far more rows than it needs, which could overload the database and fail other requests. Picking up, finishing, retrying and publishing indexing work now reads rows in proportion to the batch instead of the whole queue or many times the batch. Failure logs now include the underlying cause and PostgreSQL's error code and detail, and keep the original error when scheduling its retry also fails. On PostgreSQL, a failed media usage update now reports its own error instead of a follow-up cleanup error.

- [#5411](https://github.com/emdash-cms/emdash/pull/5411) [`9e45fb0`](https://github.com/emdash-cms/emdash/commit/9e45fb04143ab8bef404ed0b44a435a5276b9dc2) Thanks [@emdash-autofix](https://github.com/apps/emdash-autofix)! - Fixes `page:metadata` and `page:fragments` hooks running three times instead of once when rendering a page with SEO panel data, avoiding repeated plugin work and database reads.

- [#5456](https://github.com/emdash-cms/emdash/pull/5456) [`464530c`](https://github.com/emdash-cms/emdash/commit/464530c52656a477599bc0d4e21f02157e56cea7) Thanks [@emdash-autofix](https://github.com/apps/emdash-autofix)! - Reduces database rows read by `getEmDashCollection()` and `getEmDashEntry()` when hydrating taxonomy terms for default-locale entries, without changing translated-term fallback behavior.

- [#5501](https://github.com/emdash-cms/emdash/pull/5501) [`af95073`](https://github.com/emdash-cms/emdash/commit/af950733a1ac3e068d2841feb5e7422156ec810c) Thanks [@emdash-autofix](https://github.com/apps/emdash-autofix)! - Fixes excessive database reads when listing public comments on SQLite and D1. Fetching one entry's comments could scan every approved comment on the site, making D1 rows read grow with the site's total comment count even for entries with no comments. The returned comments are unchanged. The fix takes effect after the new database migration runs, automatically in the default `auto` migration mode or through `emdash migrate`.

- [#5355](https://github.com/emdash-cms/emdash/pull/5355) [`e13808d`](https://github.com/emdash-cms/emdash/commit/e13808d1fa7b5fa9d22de08376524e8b13ebf139) Thanks [@emdash-autofix](https://github.com/apps/emdash-autofix)! - Fixes excessive memory use for streamed media uploads on Node with local storage by writing incoming bytes to disk without buffering the whole file. Failed uploads leave existing files unchanged. Multipart upload and image replacement routes still buffer file data before passing it to storage.

- [#5148](https://github.com/emdash-cms/emdash/pull/5148) [`42e2ba6`](https://github.com/emdash-cms/emdash/commit/42e2ba657be1c5b726de0c27c02cca38b43495d5) Thanks [@ascorbic](https://github.com/ascorbic)! - Fixes users staying unverified after they prove they own their email address. Signing in with an emailed magic link or recovery link now marks the address verified. So does signing in through, or linking, a GitHub, Google, or Microsoft account whose provider has verified the same address. Links from `createMagicLinkUrl()`, such as sign-in handover links, are not emailed, so using one does not verify the address.
  
  The owner created through passkey setup now starts with a verified address, so comment notifications reach them.
  
  Includes database migration `101_verify_setup_owner_email`, which runs with your site's other migrations. It changes no schema. It marks the owner of an existing site verified: the first user created on the site, if they are still an admin, have a passkey, and have no linked provider account. It changes at most one row and is safe to rerun. Rolling it back does not unverify the owner.
  
  Other existing users, including owners who don't match those conditions, stay unverified after upgrading until they next sign in with a magic link, a recovery link, or a provider account. Signing in with a passkey does not verify an address.
  
  Custom `AuthAdapter` implementations can add the optional `markEmailVerified(id, email)` method, which marks the address verified only if it still matches. Without it, EmDash falls back to `updateUser()`.

- [#5221](https://github.com/emdash-cms/emdash/pull/5221) [`c9e58e3`](https://github.com/emdash-cms/emdash/commit/c9e58e3b40c80033e8edea53b56b7b3d7496b10d) Thanks [@emdash-autofix](https://github.com/apps/emdash-autofix)! - Limits site import, analysis, verification, and export steps by elapsed time as well as queries and bytes on all platforms, including Node.js and Cloudflare Workers. After five seconds, a step finishes its current unit and saves progress rather than starting more work. This can increase the number of requests on slow databases or storage, while reducing the risk of Workers CPU-limit failures during long transfers. A single unit can still exceed the platform limit; use Workers Paid and configure the deployed Worker's CPU limit for transfer workloads. This does not shorten the five-minute lease left by a platform-terminated request.
- Updated dependencies [[`c1ddce4`](https://github.com/emdash-cms/emdash/commit/c1ddce466e18b586322ca79c3c65267463e7b9e4), [`b23c4a7`](https://github.com/emdash-cms/emdash/commit/b23c4a7b4bbb38b07a7d17f84765ab5983709ead), [`73b6380`](https://github.com/emdash-cms/emdash/commit/73b63806ee69e1411e011f1ebce4e6c513b3ca52), [`26740cb`](https://github.com/emdash-cms/emdash/commit/26740cb12616c3ebf02be9aa8f8031187a43bd95), [`6f58810`](https://github.com/emdash-cms/emdash/commit/6f58810a4f917cab19c2a3576ee5861554fc671a), [`3e8bfb4`](https://github.com/emdash-cms/emdash/commit/3e8bfb4063d581345062571e02839eea11d20710), [`02db33a`](https://github.com/emdash-cms/emdash/commit/02db33a7eb7381e05975a597dfe26db707e9a75b), [`66d5347`](https://github.com/emdash-cms/emdash/commit/66d53479b6df1119be692cb692e3169166265007), [`cb2fd26`](https://github.com/emdash-cms/emdash/commit/cb2fd269ec40de608a6e843239f310d245e98059), [`2d8f179`](https://github.com/emdash-cms/emdash/commit/2d8f17917293ef6c919cbc359747795b4d2832b3), [`e36450a`](https://github.com/emdash-cms/emdash/commit/e36450a4ed32fd6458a86cc983bbedd184973460), [`3abc5bc`](https://github.com/emdash-cms/emdash/commit/3abc5bc397ced2ae8e5a4b17d0676e7e94f9a13b), [`9251491`](https://github.com/emdash-cms/emdash/commit/9251491cf4712db43c930c3ad67b54f233f02fab), [`5f5f48c`](https://github.com/emdash-cms/emdash/commit/5f5f48cf04d98b307e7079caecccd925e6a7d3eb), [`49f64a4`](https://github.com/emdash-cms/emdash/commit/49f64a40223e2d2b4da4d02f8579ec2158f6282a), [`043a0e6`](https://github.com/emdash-cms/emdash/commit/043a0e6453ad0c108c4ac829b61738f1249e3a3c), [`f2619fd`](https://github.com/emdash-cms/emdash/commit/f2619fd9fe8f7bd7f658bb48c1f620183759a39d), [`0ca2513`](https://github.com/emdash-cms/emdash/commit/0ca25137f345aaaee3df0ab79ce42fcd5ae3bd3d), [`ee10b61`](https://github.com/emdash-cms/emdash/commit/ee10b6109883a92629111574f888d2e6dc27df7a), [`3bad3ce`](https://github.com/emdash-cms/emdash/commit/3bad3ce71f1c45c7123a031c64aa5c94a4b38519), [`2b3d2b9`](https://github.com/emdash-cms/emdash/commit/2b3d2b95e34ad06f865052e00f93f536c451696e), [`ea9bd07`](https://github.com/emdash-cms/emdash/commit/ea9bd0735991d40d0aa89c67bbe22e2f61aecc09), [`f029433`](https://github.com/emdash-cms/emdash/commit/f0294337935afd48b6178cf90fe1fbe5d739d0a3), [`a194568`](https://github.com/emdash-cms/emdash/commit/a194568ae13aeea8da8fda8e6872faef7d7208bc), [`5c55a18`](https://github.com/emdash-cms/emdash/commit/5c55a183a615c17fe08ca286b090c3352248ab59), [`22744e3`](https://github.com/emdash-cms/emdash/commit/22744e3a767eb2954fa547e57f4ad802baea0e5c), [`023abd3`](https://github.com/emdash-cms/emdash/commit/023abd3a90afa6d9b6d3223e6d8917348a42a3c7), [`6d70f02`](https://github.com/emdash-cms/emdash/commit/6d70f02f3adf0ecc7aba96beabfbbd6de6ab5b3a), [`c68650c`](https://github.com/emdash-cms/emdash/commit/c68650cf6a4f13cf34a719c649171a7c281d3ad1), [`b150130`](https://github.com/emdash-cms/emdash/commit/b15013031bd781c8c80302fc144d45c969f3bcfd), [`c56eba8`](https://github.com/emdash-cms/emdash/commit/c56eba8d67efdd2ffbba842c60580bdaf176fccc), [`42e2ba6`](https://github.com/emdash-cms/emdash/commit/42e2ba657be1c5b726de0c27c02cca38b43495d5), [`362c80b`](https://github.com/emdash-cms/emdash/commit/362c80bf2d384da9cee0232699339b0f09e0f5a1)]:
  - @emdash-cms/auth@1.8.0
  - @emdash-cms/internal-utils@0.1.0
  - @emdash-cms/admin@1.8.0
  - @emdash-cms/blocks@1.8.0
  - @emdash-cms/gutenberg-to-portable-text@1.8.0

## 1.7.1

### Patch Changes

- [#5259](https://github.com/emdash-cms/emdash/pull/5259) [`af54d28`](https://github.com/emdash-cms/emdash/commit/af54d284f17bd3cda20606475c59d188d3ddc9df) Thanks [@khoinguyenpham04](https://github.com/khoinguyenpham04)! - Fixes admin text resizing when Noto Sans finishes loading. The system-font fallback the admin shows first is now sized from the upright Latin face of Noto Sans rather than an italic Cyrillic one, so it closely matches the web font and text barely reflows when the font arrives.

- [#2449](https://github.com/emdash-cms/emdash/pull/2449) [`2c98aa9`](https://github.com/emdash-cms/emdash/commit/2c98aa99d6d146cac6c387eed43060dadba32024) Thanks [@afonsojramos](https://github.com/afonsojramos)! - Fixes Cloudflare image renditions ignoring Astro's `fit` and single-keyword `position` options. Images requested with `fit="cover"` now crop to fill their box, and `cover`, `contain`, and `inside` never enlarge small sources. `fill` uses Cloudflare's `squeeze` mode, which can enlarge small sources.
  
  Cached renditions that revalidate by ETag refresh after upgrading, and renditions with different crop positions no longer share an ETag. Image requests with a `fit` value that is not valid in an HTTP header no longer fail with a 500 error, and on Cloudflare the same holds for `position`.

- [#5300](https://github.com/emdash-cms/emdash/pull/5300) [`8e7e77f`](https://github.com/emdash-cms/emdash/commit/8e7e77f0964b61a0a1b9776751af56b59ad4a7ef) Thanks [@ascorbic](https://github.com/ascorbic)! - Fixes the EmDash CLI sharing one stored login between every local dev server in the same project. Credentials saved by `emdash login` for a `localhost`, `127.0.0.1`, or `[::1]` URL now apply only to that exact scheme, host, and port, so dev servers on different ports keep separate logins.
  
  Existing local logins keep working: the first command you run against a local URL after upgrading moves the stored login to that URL. To use another local URL from the same project, run `emdash login --url <url>` for it.

- [#5300](https://github.com/emdash-cms/emdash/pull/5300) [`8e7e77f`](https://github.com/emdash-cms/emdash/commit/8e7e77f0964b61a0a1b9776751af56b59ad4a7ef) Thanks [@ascorbic](https://github.com/ascorbic)! - Updates the EmDash CLI and `EmDashClient` from `emdash/client` to follow HTTP redirects only when they stay on the same origin. A redirect to a different scheme, host, or port, or a 307 or 308 redirect for a request with a body, is no longer followed with your stored token, refresh token, or `--header` values; the command reports the redirect status instead, and `emdash login` names the origin the site redirects to.
  
  If your site URL redirects elsewhere, for example from `http://` to `https://` or from `example.com` to `www.example.com`, pass the final URL with `--url` or `EMDASH_URL`, then run `emdash login` again for that URL.

- [#5300](https://github.com/emdash-cms/emdash/pull/5300) [`8e7e77f`](https://github.com/emdash-cms/emdash/commit/8e7e77f0964b61a0a1b9776751af56b59ad4a7ef) Thanks [@ascorbic](https://github.com/ascorbic)! - Fixes EmDash CLI commands printing raw control characters from site responses in interactive terminal output. Line breaks, escape sequences, and other control characters in keys, values, and cursors now appear as visible escapes such as `\n` and `\x1b`, as do the site name, user details, and verification URL and code shown by `emdash login` and `emdash whoami`. Output with `--json`, or when stdout is not a terminal, is unchanged.

- [#5298](https://github.com/emdash-cms/emdash/pull/5298) [`42f4f7f`](https://github.com/emdash-cms/emdash/commit/42f4f7fe12eab98aeb9ef651cd0141a1c6295508) Thanks [@ascorbic](https://github.com/ascorbic)! - Updates client IP resolution on Cloudflare so EmDash no longer reads `X-Forwarded-For` implicitly when `CF-Connecting-IP` is absent. The IP used by auth rate limits, comment rate limits, comment reactions and plugin request metadata now comes from `CF-Connecting-IP` or from a header you list in `trustedProxyHeaders`.
  
  Requests from Cloudflare's edge always carry `CF-Connecting-IP`, so most sites see no change. If your Worker receives requests without it, for example through another proxy you control, add that proxy's header to `trustedProxyHeaders`, such as `trustedProxyHeaders: ["x-forwarded-for"]`.

- [#5220](https://github.com/emdash-cms/emdash/pull/5220) [`f911ced`](https://github.com/emdash-cms/emdash/commit/f911ced36690c3e1911cc6fa5810e3488b743876) Thanks [@emdash-autofix](https://github.com/apps/emdash-autofix)! - Fixes long-running CLI commands failing when a stored login token expires. The CLI refreshes the token during the command and reuses it for later requests. If an import execution step still fails, the error includes the `emdash site import resume` command to continue it.

- [#5292](https://github.com/emdash-cms/emdash/pull/5292) [`710c872`](https://github.com/emdash-cms/emdash/commit/710c872425253aebc69302c119ddf2eeaca86ec4) Thanks [@angristan](https://github.com/angristan)! - Decodes HTML entities (such as `&amp;` and `&#039;`) in WordPress site titles and taglines during WordPress plugin imports instead of storing them literally.

- [#5298](https://github.com/emdash-cms/emdash/pull/5298) [`42f4f7f`](https://github.com/emdash-cms/emdash/commit/42f4f7fe12eab98aeb9ef651cd0141a1c6295508) Thanks [@ascorbic](https://github.com/ascorbic)! - Fixes content saves by users who can edit only their own drafts, such as Contributors, so a save sent with an empty `_rev` fails with `409 CONFLICT` when the entry is published before the write, instead of changing the published entry's slug.

- [#5298](https://github.com/emdash-cms/emdash/pull/5298) [`42f4f7f`](https://github.com/emdash-cms/emdash/commit/42f4f7fe12eab98aeb9ef651cd0141a1c6295508) Thanks [@ascorbic](https://github.com/ascorbic)! - Fixes `POST /_emdash/api/content/{collection}/{id}/terms/{taxonomy}` for users who can edit only their own drafts, such as Contributors, so the request fails with `409 CONFLICT` when the entry is published while the request is in progress, instead of changing the published entry's terms.

- [#5285](https://github.com/emdash-cms/emdash/pull/5285) [`4e9e68f`](https://github.com/emdash-cms/emdash/commit/4e9e68f2411ade18c39eea6da93bfa777e1da1ab) Thanks [@angristan](https://github.com/angristan)! - Reduces server bundle size for sites that do not use the inline Portable Text editor or co-editing by keeping TipTap and ProseMirror out of the server build (for example, the Cloudflare blog template shrinks by about 240 KiB gzipped).

- [#5294](https://github.com/emdash-cms/emdash/pull/5294) [`2565bf2`](https://github.com/emdash-cms/emdash/commit/2565bf25ddc9250804e7857a8194b838d4ef8577) Thanks [@emdash-autofix](https://github.com/apps/emdash-autofix)! - Fixes redundant layout-data reads on Cloudflare sites using both the object cache and Astro's route cache. Layout prefetch now reads fresh data in the page render's cache scope instead of reading the object cache and forcing the render to load the same data again.

- [#5242](https://github.com/emdash-cms/emdash/pull/5242) [`3d4d36b`](https://github.com/emdash-cms/emdash/commit/3d4d36b246bc3c31472cf3b4a0ec9a9beaeb270f) Thanks [@emdash-autofix](https://github.com/apps/emdash-autofix)! - Fixes dashboard Recent Activity showing an entry's slug instead of its title when the collection's `titleField` is set to a field other than `title`.

- [#5291](https://github.com/emdash-cms/emdash/pull/5291) [`f525c36`](https://github.com/emdash-cms/emdash/commit/f525c364de180801b491176763e71a7932e1ee10) Thanks [@angristan](https://github.com/angristan)! - Fixes `getComments()` silently stopping at 100 approved comments on posts with larger threads by walking cursor pages up to the 500-comment cap.

- [#5018](https://github.com/emdash-cms/emdash/pull/5018) [`b63139e`](https://github.com/emdash-cms/emdash/commit/b63139ea44e7b01cdea7d5575c9f9a27516313c5) Thanks [@emdash-autofix](https://github.com/apps/emdash-autofix)! - Reduces SQLite and D1 rows read when listing plugin settings and other options by prefix, avoiding full-table scans while preserving existing prefix matching.
  
  Adds an index through a database migration. Sites using `check` migration mode must apply pending migrations before the upgraded application can initialize. Sites using `manual` mode can continue without the migration, but must apply it to benefit from the index.

- [#5299](https://github.com/emdash-cms/emdash/pull/5299) [`1266faa`](https://github.com/emdash-cms/emdash/commit/1266faaf907495538522cd9ef6a71eb0e975bbc0) Thanks [@ascorbic](https://github.com/ascorbic)! - Fixes site settings and redirect rules on requests that use a per-session database, such as playground sessions and Durable Object preview sessions created with `createPreviewMiddleware()`. Each session now reads its own `getSiteSettings()` values and redirect rules. Previously, sessions that shared a Worker isolate could receive the title, tagline and other settings, or the redirects, of a different session.

- [#5287](https://github.com/emdash-cms/emdash/pull/5287) [`5c63ba5`](https://github.com/emdash-cms/emdash/commit/5c63ba525fdb7d521e16b62925b9ad02d887a8c8) Thanks [@angristan](https://github.com/angristan)! - Defers loading `sanitize-html` in `Embed` and `HtmlBlock` until raw HTML sanitization is needed. Pages rendering Portable Text without inline HTML or provider embed HTML no longer load the HTML sanitizer on cold start.

- [#5275](https://github.com/emdash-cms/emdash/pull/5275) [`ef54a44`](https://github.com/emdash-cms/emdash/commit/ef54a4423547771594a1148274e583af04557612) Thanks [@emdash-autofix](https://github.com/apps/emdash-autofix)! - Reduces database work when loading dashboard content counts on large sites. On SQLite and D1, counts can use existing indexes without reading every full content row. Counts remain current on each load.

- [#5257](https://github.com/emdash-cms/emdash/pull/5257) [`cf135e0`](https://github.com/emdash-cms/emdash/commit/cf135e0c5a2ca6fb96d7f2f50c3ac13ca448c4c9) Thanks [@khoinguyenpham04](https://github.com/khoinguyenpham04)! - Adds each collection's `description` to the admin manifest, so the admin can size the Content Types list's loading rows before the full schema arrives. The field is present only when a collection has a description.

- [#5297](https://github.com/emdash-cms/emdash/pull/5297) [`915b2c6`](https://github.com/emdash-cms/emdash/commit/915b2c613fdf2cfda6a93f224288c8ebe4fc2dd8) Thanks [@ascorbic](https://github.com/ascorbic)! - Limits marketplace plugin bundle downloads to 512 KB. Installing or updating a plugin from the marketplace now stops downloading a larger bundle and fails with `INVALID_BUNDLE`, instead of reading the whole response into memory before checking it. Bundles that unpack to more than 256 KB were already refused, so valid plugins are not affected.

- [#5297](https://github.com/emdash-cms/emdash/pull/5297) [`915b2c6`](https://github.com/emdash-cms/emdash/commit/915b2c613fdf2cfda6a93f224288c8ebe4fc2dd8) Thanks [@ascorbic](https://github.com/ascorbic)! - Applies `maxUploadSize` to the whole request body of media uploads (`POST /_emdash/api/media`) and media replacements (`PUT /_emdash/api/media/{id}/replace`), including requests sent without a `Content-Length` header. The server now stops reading a multipart body once it exceeds `maxUploadSize` plus a 64 KB allowance for form fields and multipart framing, and responds with `413 PAYLOAD_TOO_LARGE`. Previously such a body was read in full before the file size was checked, and extra form fields were not counted. Clients that send larger bodies need a higher `maxUploadSize` in the EmDash integration options.

- [#5312](https://github.com/emdash-cms/emdash/pull/5312) [`287ba33`](https://github.com/emdash-cms/emdash/commit/287ba33b99a893ba90999b959526898d982e8f9e) Thanks [@angristan](https://github.com/angristan)! - Returns mutable `no-store` `302` responses from `/_emdash/oauth/authorize` instead of `Response.redirect()`, so custom Astro middleware can add response headers without throwing `Can't modify immutable headers`.

- [#5300](https://github.com/emdash-cms/emdash/pull/5300) [`8e7e77f`](https://github.com/emdash-cms/emdash/commit/8e7e77f0964b61a0a1b9776751af56b59ad4a7ef) Thanks [@ascorbic](https://github.com/ascorbic)! - Fixes rich text read through the CLI, MCP content tools, `EmDashClient`, or `portableTextToMarkdown` from `emdash/client` ending a preserved block's `<!--ec:block ... -->` comment early when the block's data contains `-->`. Markdown output now writes `<` and `>` in preserved block data as the JSON escapes `\u003c` and `\u003e`, which read back to the same block. Markdown written by earlier versions still reads back unchanged.

- [#5302](https://github.com/emdash-cms/emdash/pull/5302) [`c813da6`](https://github.com/emdash-cms/emdash/commit/c813da653f8386ee851f305aa54b531184dfeba8) Thanks [@ascorbic](https://github.com/ascorbic)! - Fixes reference field limits on PostgreSQL so that two entries saved at the same moment can no longer both take the last slot on a relation limited by `maxParentsPerChild` or `maxChildrenPerParent`. The save that comes second is refused in the same way as a save made after the slot was taken. SQLite, libSQL and D1 already held the limit and are unaffected.

- [#5286](https://github.com/emdash-cms/emdash/pull/5286) [`227ff67`](https://github.com/emdash-cms/emdash/commit/227ff673116ff3a57598db2b0ad3accec5ef1cfd) Thanks [@angristan](https://github.com/angristan)! - Omits client-only `react-day-picker/locale/*` calendar locales from SSR server bundles, and prunes excluded `react-day-picker/locale/*` chunks from client builds when `admin.locales` is configured.

- [#4917](https://github.com/emdash-cms/emdash/pull/4917) [`138d3b6`](https://github.com/emdash-cms/emdash/commit/138d3b67c5088c38236830c66ab9cef6b272013f) Thanks [@swissky](https://github.com/swissky)! - Speeds up content saves, including admin autosave, on collections with revisions. Also fixes a save with a stale `_rev` that could store its draft over a schedule or unschedule landing at the same moment; it now returns `CONFLICT`.

- [#5297](https://github.com/emdash-cms/emdash/pull/5297) [`915b2c6`](https://github.com/emdash-cms/emdash/commit/915b2c613fdf2cfda6a93f224288c8ebe4fc2dd8) Thanks [@ascorbic](https://github.com/ascorbic)! - Limits the size of remote images the Node.js image endpoint fetches for transformation to the site's `maxUploadSize` (50 MB by default). The endpoint now stops downloading a source image once it exceeds the limit and responds with `404`, instead of reading the whole response into memory. Sites that transform larger remote images can raise `maxUploadSize` in the EmDash integration options.

- [#5298](https://github.com/emdash-cms/emdash/pull/5298) [`42f4f7f`](https://github.com/emdash-cms/emdash/commit/42f4f7fe12eab98aeb9ef651cd0141a1c6295508) Thanks [@ascorbic](https://github.com/ascorbic)! - Updates co-editing presence so a user with no display name appears to others in the room as "Unnamed user", in each viewer's admin language, instead of by their email address. Give users a display name to have them shown by name.

- [#5302](https://github.com/emdash-cms/emdash/pull/5302) [`c813da6`](https://github.com/emdash-cms/emdash/commit/c813da653f8386ee851f305aa54b531184dfeba8) Thanks [@ascorbic](https://github.com/ascorbic)! - Fixes co-editing on Node.js so a room socket that stops reading is disconnected once 8 MB of output is waiting to be sent to it, instead of the server holding an ever-growing queue in memory. The editor reconnects and resyncs as it does after any dropped connection.

- [#5264](https://github.com/emdash-cms/emdash/pull/5264) [`ae492da`](https://github.com/emdash-cms/emdash/commit/ae492daef7fb2a3b55ac80af49ca194a9b2dcdc3) Thanks [@emdash-autofix](https://github.com/apps/emdash-autofix)! - Fixes content updates publishing draft edits when a collection schema read fails. The save now returns an error without changing content or revisions, rather than bypassing draft staging and field normalization.

- [#5271](https://github.com/emdash-cms/emdash/pull/5271) [`63b57fb`](https://github.com/emdash-cms/emdash/commit/63b57fbdfe63207ac478c0b674fa750b33377c16) Thanks [@emdash-autofix](https://github.com/apps/emdash-autofix)! - Fixes local `$media.file` imports in the setup wizard and dev-bypass on Cloudflare Workers, including `astro dev`. Astro embeds referenced files from the seed directory so setup does not need runtime filesystem access. Embedded media increases the server bundle size and can exceed Cloudflare Workers script-size limits; use public URLs for large media collections.

- [#5302](https://github.com/emdash-cms/emdash/pull/5302) [`c813da6`](https://github.com/emdash-cms/emdash/commit/c813da653f8386ee851f305aa54b531184dfeba8) Thanks [@ascorbic](https://github.com/ascorbic)! - Fixes the Node.js cron scheduler so that scheduling or cancelling several plugin cron tasks at once, or while a scheduled run is in progress, leaves a single wake-up. Previously, overlapping changes could leave extra timers that kept running cron and maintenance work more often than intended until the server restarted.

- [#5300](https://github.com/emdash-cms/emdash/pull/5300) [`8e7e77f`](https://github.com/emdash-cms/emdash/commit/8e7e77f0964b61a0a1b9776751af56b59ad4a7ef) Thanks [@ascorbic](https://github.com/ascorbic)! - Fixes `emdash site export` accepting an export whose file index lists the same record chunk content under more than one path. Such an index never comes from a valid export. The command now stops with `TRANSFER_MANIFEST_INVALID` before downloading any files. A media file whose bytes match a record chunk is still downloaded once and written under both paths.

- [#5217](https://github.com/emdash-cms/emdash/pull/5217) [`ad0e396`](https://github.com/emdash-cms/emdash/commit/ad0e39674144a7291652fc0d9da6780894a1e5cb) Thanks [@SantiagoSM2000](https://github.com/SantiagoSM2000)! - Fixes duplicate entries in revision history when publishing an unmodified draft. **Publish now** in the admin no longer saves first when there are no unsaved edits, and a content update (`PUT /_emdash/api/content/:collection/:id`) whose fields, slug, and reference selections match the current draft no longer creates a revision or stages a draft on a published entry. A manual save that matches an existing autosave now keeps that autosave revision instead of adding a copy.

- [#5216](https://github.com/emdash-cms/emdash/pull/5216) [`939ae35`](https://github.com/emdash-cms/emdash/commit/939ae35c6362f30153b6de6425ecbba8a7b3bc58) Thanks [@emdash-autofix](https://github.com/apps/emdash-autofix)! - Fixes media-usage maintenance getting stuck after an interrupted bulk repair, such as one that exceeded Cloudflare D1's per-invocation request limit. Maintenance can resume incremental reindexing 15 minutes after the last bulk repair attempt, allowing collection readiness and media usage counts to recover. Starting another bulk repair restarts that wait and can restart the maintenance scan from the first entry. A manual repair still running after 15 minutes can also be superseded by maintenance, including unbounded repairs on Node.js.

- [#5279](https://github.com/emdash-cms/emdash/pull/5279) [`cb32b27`](https://github.com/emdash-cms/emdash/commit/cb32b27b40fcf2c93b4a8448bb435744d2bd6b70) Thanks [@emdash-autofix](https://github.com/apps/emdash-autofix)! - Fixes `emdash export-seed` leaving images in rich text, galleries, and content blocks pointing at the source database. Nested media now exports as `$media` references so seeding the export imports those images into the destination site.

- [#5204](https://github.com/emdash-cms/emdash/pull/5204) [`1f34ae9`](https://github.com/emdash-cms/emdash/commit/1f34ae9dc2c877a1dea6633f3ee7dc756daa0292) Thanks [@emdash-autofix](https://github.com/apps/emdash-autofix)! - Fixes JPEG image requests using Astro's `f=jpg` parameter falling back to the full-size original on Cloudflare. Both `jpg` and `jpeg` now select JPEG output for image transformations.

- [#5300](https://github.com/emdash-cms/emdash/pull/5300) [`8e7e77f`](https://github.com/emdash-cms/emdash/commit/8e7e77f0964b61a0a1b9776751af56b59ad4a7ef) Thanks [@ascorbic](https://github.com/ascorbic)! - Fixes how `emdash import wordpress --execute` applies custom field mappings. A custom field mapped to `status`, or to a nested field under `status`, no longer replaces the `draft` status of a post that is password-protected in WordPress. Custom field names that contain a `__proto__`, `constructor`, or `prototype` segment, such as `section.__proto__.title`, are now skipped.

- [#5297](https://github.com/emdash-cms/emdash/pull/5297) [`915b2c6`](https://github.com/emdash-cms/emdash/commit/915b2c613fdf2cfda6a93f224288c8ebe4fc2dd8) Thanks [@ascorbic](https://github.com/ascorbic)! - Limits the size of each attachment the WordPress importer downloads to the site's `maxUploadSize` (50 MB by default). An attachment over the limit is now reported as failed with "File exceeds the upload size limit", and the importer stops downloading it, instead of reading the whole file into memory. To import larger attachments, raise `maxUploadSize` in the EmDash integration options before running the import.

- [#5289](https://github.com/emdash-cms/emdash/pull/5289) [`e197b06`](https://github.com/emdash-cms/emdash/commit/e197b06d3a7f1d694e296f6f481452fae893e33a) Thanks [@emdash-autofix](https://github.com/apps/emdash-autofix)! - Removes a redundant redirect and settings freshness check on cacheable page requests to cold Workers, reducing database round trips before the response is returned.
- Updated dependencies [[`879b55b`](https://github.com/emdash-cms/emdash/commit/879b55b91ff8a2b5da43832599f22ee754c18791), [`1a8aa4d`](https://github.com/emdash-cms/emdash/commit/1a8aa4dd1d52294a0b26656ff38e7f3ae911f88a), [`32ad3f1`](https://github.com/emdash-cms/emdash/commit/32ad3f1b3693925089c74cf7b8865fffe4c6f505), [`cf135e0`](https://github.com/emdash-cms/emdash/commit/cf135e0c5a2ca6fb96d7f2f50c3ac13ca448c4c9), [`2ff5532`](https://github.com/emdash-cms/emdash/commit/2ff553296e70161450f9c61601a6102b3fc91e5a), [`043c7c4`](https://github.com/emdash-cms/emdash/commit/043c7c4c3d8302e735af783d09995c2c847db8c3), [`8f8b573`](https://github.com/emdash-cms/emdash/commit/8f8b5736df32f3794824223a2e3f5f6689209d40), [`5f8addc`](https://github.com/emdash-cms/emdash/commit/5f8addc14bb60f786dda729fa4cda5233720825d), [`b31f559`](https://github.com/emdash-cms/emdash/commit/b31f55933a344c5d30617b42c06027a2ef8e8951), [`377df25`](https://github.com/emdash-cms/emdash/commit/377df257ac6e1ae376441b95eed9a817a12e8eb3), [`3586a70`](https://github.com/emdash-cms/emdash/commit/3586a70444452811e6a7c4783e591c1b94078f4e), [`a9a25a6`](https://github.com/emdash-cms/emdash/commit/a9a25a6a6db257f2d4382b410fac6c6f5e9dd665), [`f6bdc6d`](https://github.com/emdash-cms/emdash/commit/f6bdc6d0bf4f34a4ab0f31be6267b30cfc0914dd), [`227ff67`](https://github.com/emdash-cms/emdash/commit/227ff673116ff3a57598db2b0ad3accec5ef1cfd), [`42f4f7f`](https://github.com/emdash-cms/emdash/commit/42f4f7fe12eab98aeb9ef651cd0141a1c6295508), [`42f4f7f`](https://github.com/emdash-cms/emdash/commit/42f4f7fe12eab98aeb9ef651cd0141a1c6295508), [`ad0e396`](https://github.com/emdash-cms/emdash/commit/ad0e39674144a7291652fc0d9da6780894a1e5cb), [`85c6803`](https://github.com/emdash-cms/emdash/commit/85c68031d371fbea8a5404af4a39924f5fa6e81e), [`01b7bc8`](https://github.com/emdash-cms/emdash/commit/01b7bc8187ccfc6744fdef4b857010acd2e4cd45), [`673039f`](https://github.com/emdash-cms/emdash/commit/673039f121def3949ec66b0a2ae41a075ae1c395), [`dc2600a`](https://github.com/emdash-cms/emdash/commit/dc2600a5e178e56fb433dd7ac4d8973c4d71f90a), [`9eea223`](https://github.com/emdash-cms/emdash/commit/9eea2233d3295ebdf7d5127e2a11fa0a80d69fde)]:
  - @emdash-cms/admin@1.7.1
  - @emdash-cms/auth@1.7.1
  - @emdash-cms/registry-verification@0.4.1
  - @emdash-cms/blocks@1.7.1
  - @emdash-cms/gutenberg-to-portable-text@1.7.1
