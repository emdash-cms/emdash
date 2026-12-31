# @emdash-cms/admin

## 1.9.0

### Minor Changes

- [#5639](https://github.com/emdash-cms/emdash/pull/5639) [`5759ae9`](https://github.com/emdash-cms/emdash/commit/5759ae9e72a54c51edbdf9464e714c51d5acef05) Thanks [@noah-pham](https://github.com/noah-pham)! - Adds a Bylines column to the admin content list. Each entry shows up to three byline avatars, the first byline's name, and a count of the others. An entry with no credited bylines shows its author's byline, if the author has one, and marks it as automatic. On narrow screens the name and count appear under the entry's title.

### Patch Changes

- [#5615](https://github.com/emdash-cms/emdash/pull/5615) [`9c82392`](https://github.com/emdash-cms/emdash/commit/9c82392d8981e669356ae925874c79309c0a186b) Thanks [@DavidPivert](https://github.com/DavidPivert)! - Updates the French translation so every string in the admin catalog is translated, including revisions, editorial comments, menus, cache settings and email settings. The button that confirms a media choice now reads “Sélectionner” instead of “Liste déroulante”.

- [#5641](https://github.com/emdash-cms/emdash/pull/5641) [`de751e1`](https://github.com/emdash-cms/emdash/commit/de751e159afe10583ba2ed4f665126d6bdff472b) Thanks [@CacheMeOwside](https://github.com/CacheMeOwside)! - Updates the Hindi (`hi`) translation, including the menu editor, cache settings, dark mode image variants, and the EmDash update banner.

- [#5558](https://github.com/emdash-cms/emdash/pull/5558) [`28feed5`](https://github.com/emdash-cms/emdash/commit/28feed59be41159f2c9f6bc725e2ebee8f2ed83c) Thanks [@noah-pham](https://github.com/noah-pham)! - Updates the EmDash update banner on the admin dashboard to show the `npx upgrade-emdash@latest` command with a copy button, with links to the new version's release notes and the updating guide.

- [#5626](https://github.com/emdash-cms/emdash/pull/5626) [`0fe541d`](https://github.com/emdash-cms/emdash/commit/0fe541d47ab6fce4f26ac0e0146b2c07c6ca046d) Thanks [@DavidPivert](https://github.com/DavidPivert)! - Corrects existing French admin translations. Passkey messages no longer say “mot de passe” (password), mistranslated buttons and status labels now match what they do, and terms such as “autorisation” and “place de marché” are used consistently.

- [#5523](https://github.com/emdash-cms/emdash/pull/5523) [`70c43da`](https://github.com/emdash-cms/emdash/commit/70c43dabca93deeb16678c1fe21061eac754e516) Thanks [@onvarga](https://github.com/onvarga)! - Adds Czech translations for the editor, publishing calendar, imports and site settings. Fixes Czech plural forms in media imports and file counts.

- [#5317](https://github.com/emdash-cms/emdash/pull/5317) [`ac0af6d`](https://github.com/emdash-cms/emdash/commit/ac0af6d7192f49ea57b7ff7d67b2efe17ef14f54) Thanks [@theshubh77](https://github.com/theshubh77)! - Updates Hindi (`hi`) admin UI translations to use transliterated `इम्पोर्ट` and `एक्सपोर्ट` across site transfer and WordPress import screens, and fixes the standalone `Users` label plural form.

- [#5660](https://github.com/emdash-cms/emdash/pull/5660) [`80df98f`](https://github.com/emdash-cms/emdash/commit/80df98ffbbffd4e7a74a3fae5fbeda7d2a2717fd) Thanks [@Zahid09987](https://github.com/Zahid09987)! - Updates the Indonesian (`id`) admin catalog to translate automatic byline labels in content lists.

- [#5524](https://github.com/emdash-cms/emdash/pull/5524) [`62ff818`](https://github.com/emdash-cms/emdash/commit/62ff81824cd237790340314d0c21c46b2821790e) Thanks [@Zahid09987](https://github.com/Zahid09987)! - Updates the Indonesian (`id`) admin catalog to translate the cache settings screen, cache invalidation messages, and admin shell load-failure notices.

- [#5573](https://github.com/emdash-cms/emdash/pull/5573) [`3bccb42`](https://github.com/emdash-cms/emdash/commit/3bccb42a5ee4e2744acfd7f487b87078e8b7e815) Thanks [@Yusaku01](https://github.com/Yusaku01)! - Updates Japanese admin translations for the menu editor, the cache settings page, the admin load error screen, and dark mode image variants in rich text.

- [#5649](https://github.com/emdash-cms/emdash/pull/5649) [`61489da`](https://github.com/emdash-cms/emdash/commit/61489daa25a140d56d3163f7ae2a354ee3fa4de7) Thanks [@emdash-autofix](https://github.com/apps/emdash-autofix)! - Fixes passkey sign-in and registration with 1Password when the server omits credential restrictions or authenticator hints, avoiding timeouts or an unexpected fallback to Chrome's passkey prompt.

- [#5568](https://github.com/emdash-cms/emdash/pull/5568) [`da961b6`](https://github.com/emdash-cms/emdash/commit/da961b6cb2e811e850bfaeb1ea59f314c14db186) Thanks [@emdash-autofix](https://github.com/apps/emdash-autofix)! - Fixes content-list date filters to use browser-local calendar days, matching the dates shown in the list instead of excluding entries near midnight in non-UTC time zones.

- [#5690](https://github.com/emdash-cms/emdash/pull/5690) [`510a0c1`](https://github.com/emdash-cms/emdash/commit/510a0c13bae162b2b9d379a23542c8d35fe1f54c) Thanks [@emdash-autofix](https://github.com/apps/emdash-autofix)! - Fixes internal admin links with query strings or URL fragments reloading the whole page instead of navigating client-side, including taxonomy sidebar links, breadcrumbs, and content links that carry `?locale=`.

- [#5634](https://github.com/emdash-cms/emdash/pull/5634) [`d9fc005`](https://github.com/emdash-cms/emdash/commit/d9fc005242341cd863be74c839a2c8c59cefd613) Thanks [@arjen-mediasoep](https://github.com/arjen-mediasoep)! - Updates the Dutch (nl) admin translation so every string in the catalog is translated, including editorial comments, co-editing, revisions, sidebars, menus, cache settings and email settings, which previously appeared in English. Byline labels now consistently use “auteursvermelding”, and editorial comments use “opmerking” so they are not confused with visitor comments (“reactie”).

- [#5588](https://github.com/emdash-cms/emdash/pull/5588) [`1d80ba6`](https://github.com/emdash-cms/emdash/commit/1d80ba66d953cef6035e7197954ed8348a5204e8) Thanks [@kegren](https://github.com/kegren)! - Translates the Swedish admin strings added in 1.8, including the redesigned menu editor, the Cache settings page, dark mode image variants, the admin loading screen and the core update banner.

- [#5569](https://github.com/emdash-cms/emdash/pull/5569) [`c69b2d7`](https://github.com/emdash-cms/emdash/commit/c69b2d70617678a28b2a3ab47c8fafb40b11266c) Thanks [@emdash-autofix](https://github.com/apps/emdash-autofix)! - Fixes content lists showing datetime fields on a different calendar day from the editor when the browser and site timezones differ. Custom datetime columns and datetime fields used as the Date column now use the site timezone; system timestamps keep their existing display behavior.

- [#5633](https://github.com/emdash-cms/emdash/pull/5633) [`e1db82a`](https://github.com/emdash-cms/emdash/commit/e1db82a608810f358cdae1783f82a4366540eee1) Thanks [@emdash-autofix](https://github.com/apps/emdash-autofix)! - Fixes image settings closing instead of opening the Replace, Edit asset, or dark mode variant dialog when the document contains a code block.

- [#5614](https://github.com/emdash-cms/emdash/pull/5614) [`c6f31bb`](https://github.com/emdash-cms/emdash/commit/c6f31bbc1f26bdd35f5d183bfbf4badb63290f3a) Thanks [@emdash-autofix](https://github.com/apps/emdash-autofix)! - Fixes WordPress imports so newly created entries receive local media IDs, dimensions, and low-quality placeholders, allowing responsive images to generate `srcset`. A media-only WXR import copies attachments without changing existing entries, while continuing a split import updates only unchanged entries created by that split import.
  
  Use **Continue This Split Import** on the same page for the next part of a split WXR export; **Import Another File** starts an independent import. Imports with URL rewrite failures report errors on completion and retain acknowledged counts and warnings. A split WXR part containing only attachments can be imported for its media without importing its menus or taxonomy terms. Upgrading does not repair previous imports or reconstruct missing cross-part featured-image associations.
  
  Media-only parts do not run the site-wide URL localization pass. After reloading the page or starting an independent import, earlier entries keep their WordPress URLs. To localize those URLs deliberately, use the authenticated `/_emdash/api/import/wordpress/rewrite-urls` API with a reviewed URL map and explicit collection list. This repairs URLs only, not missing image metadata.

- [#5572](https://github.com/emdash-cms/emdash/pull/5572) [`b4dc02c`](https://github.com/emdash-cms/emdash/commit/b4dc02c85022f651b80d723f33c3cea5ffdb8a45) Thanks [@zaochih](https://github.com/zaochih)! - Adds Simplified Chinese (zh-CN) translations for the menu editor, the cache settings page, dark mode image variants, the update banner and the admin loading screen, fixes mistranslated and awkward zh-CN strings, and makes the wording consistent: the admin now addresses you as 你 instead of 您, and terms such as collection and taxonomy are translated the same way everywhere.

- [#5657](https://github.com/emdash-cms/emdash/pull/5657) [`a983965`](https://github.com/emdash-cms/emdash/commit/a983965419a29b9c2864cbbb48d4fd18eb207533) Thanks [@PeterDaveHello](https://github.com/PeterDaveHello)! - Adds Traditional Chinese (zh-TW) translations for the menu editor, cache settings, and editorial comments that previously appeared in English. Clarifies publishing prompts and media labels for editors in Taiwan.
- Updated dependencies []:
  - @emdash-cms/blocks@1.9.0

## 1.8.0

### Minor Changes

- [#5473](https://github.com/emdash-cms/emdash/pull/5473) [`49f64a4`](https://github.com/emdash-cms/emdash/commit/49f64a40223e2d2b4da4d02f8579ec2158f6282a) Thanks [@swissky](https://github.com/swissky)! - Adds a **Cache** page under **Settings** for administrators (`settings:manage`) to manually refresh cached pages after changes made outside EmDash:
  
  - **Refresh all pages** invalidates every EmDash content, chrome, and object cache, with an opt-in checkbox (off by default) to also invalidate pages tagged `all`.
  - **Refresh a path** invalidates one exact URL path (both with and without a trailing slash, without query parameters).

- [#5471](https://github.com/emdash-cms/emdash/pull/5471) [`043a0e6`](https://github.com/emdash-cms/emdash/commit/043a0e6453ad0c108c4ac829b61738f1249e3a3c) Thanks [@mvvmm](https://github.com/mvvmm)! - Adds an opt-in `dark_action_id` option to the Block Kit `media_picker` element (`mediaPicker("logo", "Logo", { darkActionId: "logo_dark" })`), so editors can add a dark mode image to a picked image in a plugin's Portable Text block. Setting `dark_action_id` enables the dark mode variant slot and stores the variant's URL beside the primary value under that key, so existing values stay plain URL strings and existing plugins can keep their own key names. Render both with `<Image image={node.logo} darkVariant={node.logo_dark} />`.

- [#5159](https://github.com/emdash-cms/emdash/pull/5159) [`f2619fd`](https://github.com/emdash-cms/emdash/commit/f2619fd9fe8f7bd7f658bb48c1f620183759a39d) Thanks [@khoinguyenpham04](https://github.com/khoinguyenpham04)! - Redesigns the admin's menu editor and Menus list so editors can build navigation with fewer dialogs.
  
  - **Add items** opens one dialog that adds entries from any visible collection, taxonomy terms, listing pages ("All Posts"), custom links and headings. Editors can pick several items from different sources and add them together at the top level or inside a chosen item. Each pick shows the path it links to, and picks already in the menu are marked.
  - Menu items appear in one list, with a divider between top-level items; nested items stay grouped under their parent. Drag a row to reorder it, or drag it sideways to nest it; a line marks where it will land and starts at the depth it will land at. The same moves work from the keyboard through the row's drag handle and from each row's "⋯" menu.
  - Each row shows where the item goes, such as a URL, an entry's path, "All Posts" or "Categories · Design". A badge marks items the site leaves out: the content list's Draft or Scheduled badge, or In trash or Not found when the linked entry is gone. The Edit dialog links to the entry or taxonomy so the problem can be fixed there.
  - A menu item's **Link** field searches the site's entries, terms and listing pages as the editor types, in **Add items** and in the Edit dialog. Picking one links the item to it, so the link follows the entry's slug and URL pattern. When a typed URL already goes to something on the site, including through a redirect, the field offers **Use the page**. **Change** in the Edit dialog switches what an existing item links to, keeping the current link until another is picked, and opening the field there lists recently updated entries and the listing pages.
  - Menus list cards show a small drawing of each menu's top-level items.
  
  Stored menus and site rendering don't change. A few editing behaviors do:
  
  - The Edit dialog no longer has a **Parent** select. Drag the item or use its "⋯" menu to move it.
  - New custom links take a label and URL. Set **Open in new tab** and **CSS classes** from the Edit dialog after adding the link.
  - Turning **Open in new tab** off now clears the link's target, so a link that opened in a new tab can switch back.
  - The editor nests items up to three levels deep. Deeper items created through the API or MCP still appear at their depth, but the editor doesn't move an item below the third level.

- [#5472](https://github.com/emdash-cms/emdash/pull/5472) [`f029433`](https://github.com/emdash-cms/emdash/commit/f0294337935afd48b6178cf90fe1fbe5d739d0a3) Thanks [@mvvmm](https://github.com/mvvmm)! - Adds a dark mode variant for images in Portable Text fields. Set `options: { darkVariant: true }` on a `portableText` field, or switch on **Dark mode variant** when you edit the field, and the image settings panel offers **Add dark mode variant** for each image in the text. The option also works on `portableText` fields in block types, and rich text inside a block now has the image settings panel. The variant is stored on the image node as `darkVariant: { asset, width?, height?, blurhash?, dominantColor? }`, in the same shape as the node's own asset, and shares the image's alt text, caption, link, alignment, and display size.
  
  `PortableText` renders both images with the `emdash-image--light` and `emdash-image--dark` classes that `Image` uses, so templates need no change. Seed files can give the variant's `asset` a `$media` reference, and media usage records the variant at `<path>.darkVariant`. Image nodes without a variant are stored and rendered as before.

- [#5266](https://github.com/emdash-cms/emdash/pull/5266) [`a194568`](https://github.com/emdash-cms/emdash/commit/a194568ae13aeea8da8fda8e6872faef7d7208bc) Thanks [@ascorbic](https://github.com/ascorbic)! - Adds a notice to the **404 Errors** tab on the **Redirects** page when the site sets `notFoundLog: false`, so an empty or unchanging list isn't mistaken for a site with no missed paths.

- [#5470](https://github.com/emdash-cms/emdash/pull/5470) [`22744e3`](https://github.com/emdash-cms/emdash/commit/22744e3a767eb2954fa547e57f4ad802baea0e5c) Thanks [@mvvmm](https://github.com/mvvmm)! - Adds an opt-in dark mode variant to `image` sub-fields in repeaters, so editors can pick a second image for dark color schemes in each row, such as a logo strip. Set `darkVariant: true` on the sub-field, next to its `type`, or switch on **Dark mode variant** for the sub-field in the field editor:
  
  ```json
  { "slug": "logo", "label": "Logo", "type": "image", "darkVariant": true }
  ```
  
  It works in collection repeaters and in repeaters inside block types. The variant is stored under the row's image value as `darkVariant`, the same shape as top-level image fields, so `<Image image={row.logo} />` renders both images with no template change. The schema API, block type validation, and seed validation reject `darkVariant` on a sub-field that is not an `image`, or with a non-boolean value. In a block type, a list whose image sub-field sets `darkVariant` opens its items to edit them instead of showing a table.

- [#5489](https://github.com/emdash-cms/emdash/pull/5489) [`6d70f02`](https://github.com/emdash-cms/emdash/commit/6d70f02f3adf0ecc7aba96beabfbbd6de6ab5b3a) Thanks [@swissky](https://github.com/swissky)! - Reduces the server bundle size of EmDash sites by stopping SSR builds from bundling all full admin UI locale catalogs (net reduction of about 9.2 MiB raw / 3.0 MiB gzipped in the Cloudflare demo) and adds `loadServerMessages()` to `@emdash-cms/admin/locales/server` to load compact per-locale catalogs containing only server-rendered strings (admin loading shell, visual editing toolbar, and system emails).
  
  - `loadVisualEditingToolbarLabels()` and the `@emdash-cms/admin/locales/emails` helpers now load the compact server catalogs instead of the full admin UI catalog, and `admin.locales` filters those server catalogs as well.
  - The admin UI now loads its active full translation catalog in the browser on open instead of receiving a serialized catalog in the admin page HTML. If both the requested and English fallback catalogs fail to load, or plugin admin modules fail to load, the admin shows a localized message with a reload button instead of hanging on the boot loader.

### Patch Changes

- [#5399](https://github.com/emdash-cms/emdash/pull/5399) [`b23c4a7`](https://github.com/emdash-cms/emdash/commit/b23c4a7b4bbb38b07a7d17f84765ab5983709ead) Thanks [@swissky](https://github.com/swissky)! - Adds `@emdash-cms/internal-utils`, a new internal dependency of `emdash` and `@emdash-cms/admin` that holds the slug, HTML block, table, video block, editorial anchor and co-editing helpers both packages share. It installs automatically, and existing imports from `@emdash-cms/admin/slugify`, `@emdash-cms/admin/html-block`, `@emdash-cms/admin/portable-text-table` and `@emdash-cms/admin/internal/*` keep working. `@emdash-cms/internal-utils` is not a public API: do not import it directly, because its exports may change without notice.

- [#5337](https://github.com/emdash-cms/emdash/pull/5337) [`73b6380`](https://github.com/emdash-cms/emdash/commit/73b63806ee69e1411e011f1ebce4e6c513b3ca52) Thanks [@emdash-autofix](https://github.com/apps/emdash-autofix)! - Fixes plugin admin page notifications covering the header and showing content through their background in dark mode. Notifications now use the shared accessible toast region with a solid surface and a dismiss button, and remain visible until dismissed, another interaction starts, or the page is left instead of disappearing after four seconds.

- [#5384](https://github.com/emdash-cms/emdash/pull/5384) [`6f58810`](https://github.com/emdash-cms/emdash/commit/6f58810a4f917cab19c2a3576ee5861554fc671a) Thanks [@swissky](https://github.com/swissky)! - Enables Finnish (Suomi) in the admin UI language picker on the sign-in page and in Settings. Browsers that prefer Finnish now select the Finnish admin automatically, and sites configured with Finnish send system emails (invite, sign-in, recovery, and domain-move notices) in Finnish. To exclude Finnish from the admin, set `admin.locales` without `"fi"` (for example, `admin: { locales: ["en"] }`).

- [#5365](https://github.com/emdash-cms/emdash/pull/5365) [`3e8bfb4`](https://github.com/emdash-cms/emdash/commit/3e8bfb4063d581345062571e02839eea11d20710) Thanks [@SantiagoSM2000](https://github.com/SantiagoSM2000)! - Adds Latin American Spanish (`es-419`) translations for browsing and selecting files, editing images, tracking file usage, uploading files, and managing folders in the admin media library.

- [#5474](https://github.com/emdash-cms/emdash/pull/5474) [`02db33a`](https://github.com/emdash-cms/emdash/commit/02db33a7eb7381e05975a597dfe26db707e9a75b) Thanks [@Zahid09987](https://github.com/Zahid09987)! - Updates the Indonesian (`id`) admin catalog to translate the admin shell page title and initial loading message.

- [#5517](https://github.com/emdash-cms/emdash/pull/5517) [`66d5347`](https://github.com/emdash-cms/emdash/commit/66d53479b6df1119be692cb692e3169166265007) Thanks [@Zahid09987](https://github.com/Zahid09987)! - Updates the Indonesian (`id`) admin catalog to translate the redesigned menu editor controls, link picker, and dark-mode image settings.

- [#5418](https://github.com/emdash-cms/emdash/pull/5418) [`cb2fd26`](https://github.com/emdash-cms/emdash/commit/cb2fd269ec40de608a6e843239f310d245e98059) Thanks [@swissky](https://github.com/swissky)! - Removes the `emdash` server dependency on `@emdash-cms/admin/api-path` by moving the shared URL path encoding helpers into `@emdash-cms/internal-utils/api-path`, reducing cross-package coupling during server and Cloudflare Workers bundling. Existing imports from `@emdash-cms/admin/api-path` and `emdash/internal/api-path` continue to work unchanged.

- [#5308](https://github.com/emdash-cms/emdash/pull/5308) [`2d8f179`](https://github.com/emdash-cms/emdash/commit/2d8f17917293ef6c919cbc359747795b4d2832b3) Thanks [@davide-cardelli](https://github.com/davide-cardelli)! - Translates into Italian the admin strings that appeared in English after 1.7.0, including editorial comments, the dashboard and the unpublish dialog, and aligns the editor's unpublish button with the dialog wording.

- [#5485](https://github.com/emdash-cms/emdash/pull/5485) [`e36450a`](https://github.com/emdash-cms/emdash/commit/e36450a4ed32fd6458a86cc983bbedd184973460) Thanks [@Yusaku01](https://github.com/Yusaku01)! - Updates Japanese admin translations for the initial loading shell and the 404 logging notice in Redirects.

- [#5502](https://github.com/emdash-cms/emdash/pull/5502) [`3abc5bc`](https://github.com/emdash-cms/emdash/commit/3abc5bc397ced2ae8e5a4b17d0676e7e94f9a13b) Thanks [@Yusaku01](https://github.com/Yusaku01)! - Updates Japanese admin translations for the dark mode image picker in Block Kit media fields.

- [#5014](https://github.com/emdash-cms/emdash/pull/5014) [`9251491`](https://github.com/emdash-cms/emdash/commit/9251491cf4712db43c930c3ad67b54f233f02fab) Thanks [@akiyan](https://github.com/akiyan)! - Fixes the rich text editor committing the first character of an input method (IME) composition too early, so the whole phrase stays available for conversion.

- [#5083](https://github.com/emdash-cms/emdash/pull/5083) [`5f5f48c`](https://github.com/emdash-cms/emdash/commit/5f5f48cf04d98b307e7079caecccd925e6a7d3eb) Thanks [@SantiagoSM2000](https://github.com/SantiagoSM2000)! - Fixes the admin boot loader and initial page title to render in the active admin locale instead of hardcoded English before the React app hydrates.

- [#5333](https://github.com/emdash-cms/emdash/pull/5333) [`0ca2513`](https://github.com/emdash-cms/emdash/commit/0ca25137f345aaaee3df0ab79ce42fcd5ae3bd3d) Thanks [@emdash-autofix](https://github.com/apps/emdash-autofix)! - Fixes missing descriptions beneath select fields in plugin settings forms.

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

- [#5416](https://github.com/emdash-cms/emdash/pull/5416) [`3bad3ce`](https://github.com/emdash-cms/emdash/commit/3bad3ce71f1c45c7123a031c64aa5c94a4b38519) Thanks [@swissky](https://github.com/swissky)! - Reduces the JavaScript bundled with the admin UI and inline editor. The full Phosphor icon catalog now loads only when a screen renders an icon that is not already statically bundled.

- [#5005](https://github.com/emdash-cms/emdash/pull/5005) [`2b3d2b9`](https://github.com/emdash-cms/emdash/commit/2b3d2b95e34ad06f865052e00f93f536c451696e) Thanks [@bimsonz](https://github.com/bimsonz)! - Fixes the Portable Text editor asking for a URL when inserting a plugin block that declares `fields: []`, and saving what was typed as the block's `id`. Choosing the block in the slash menu now inserts it straight away, and its card no longer shows **Edit URL**.

- [#4897](https://github.com/emdash-cms/emdash/pull/4897) [`ea9bd07`](https://github.com/emdash-cms/emdash/commit/ea9bd0735991d40d0aa89c67bbe22e2f61aecc09) Thanks [@saarius](https://github.com/saarius)! - Fixes keyboard focus in plugin content editor panels when saving a form, showing an error, or retrying replaces the active control. Focus now stays inside the panel—including inside the mobile Settings sheet—so the next Tab press lands on the updated panel instead of escaping behind the sheet or past the section.

- [#5513](https://github.com/emdash-cms/emdash/pull/5513) [`5c55a18`](https://github.com/emdash-cms/emdash/commit/5c55a183a615c17fe08ca286b090c3352248ab59) Thanks [@khoinguyenpham04](https://github.com/khoinguyenpham04)! - Fixes image settings closing, and losing unapplied changes, when you click into, collapse, or remove another rich text field, block, or widget whose image settings you opened earlier. Image settings that another image's settings replaced now reopen on the first click.

- [#5290](https://github.com/emdash-cms/emdash/pull/5290) [`023abd3`](https://github.com/emdash-cms/emdash/commit/023abd3a90afa6d9b6d3223e6d8917348a42a3c7) Thanks [@Stormster](https://github.com/Stormster)! - Fixes required select fields in the content editor not being announced as required by screen readers. Required selects, including those inside blocks fields, are now marked required on the control, like the other required field types.

- [#5121](https://github.com/emdash-cms/emdash/pull/5121) [`c68650c`](https://github.com/emdash-cms/emdash/commit/c68650cf6a4f13cf34a719c649171a7c281d3ad1) Thanks [@SantiagoSM2000](https://github.com/SantiagoSM2000)! - Prevents long locale labels such as `Español (Latinoamérica)` from wrapping onto two lines and overflowing the admin Settings language combobox trigger.

- [#5350](https://github.com/emdash-cms/emdash/pull/5350) [`b150130`](https://github.com/emdash-cms/emdash/commit/b15013031bd781c8c80302fc144d45c969f3bcfd) Thanks [@emdash-autofix](https://github.com/apps/emdash-autofix)! - Fixes plugin settings select options with an empty value appearing in placeholder text color and being cleared on save instead of preserved as the selected option.

- [#5227](https://github.com/emdash-cms/emdash/pull/5227) [`c56eba8`](https://github.com/emdash-cms/emdash/commit/c56eba8d67efdd2ffbba842c60580bdaf176fccc) Thanks [@emdash-autofix](https://github.com/apps/emdash-autofix)! - Fixes the Media Library toolbar and media grid jumping down when the media usage setup banner appears. Administrators now see a loading indicator in place of the search, filters and media grid until the media usage status has loaded; the heading, upload and folder actions remain available.

- [#5484](https://github.com/emdash-cms/emdash/pull/5484) [`362c80b`](https://github.com/emdash-cms/emdash/commit/362c80bf2d384da9cee0232699339b0f09e0f5a1) Thanks [@zaochih](https://github.com/zaochih)! - Adds the remaining Simplified Chinese admin translations, including the admin page title and loading screen, the dashboard overview, and the visual editing messages for commenting on a selection. Two plural messages now use their singular wording when the count is 1: the problem count in blocks fields ("前往该问题") and the notice about entries rejected by a publishing policy.
- Updated dependencies [[`b23c4a7`](https://github.com/emdash-cms/emdash/commit/b23c4a7b4bbb38b07a7d17f84765ab5983709ead), [`26740cb`](https://github.com/emdash-cms/emdash/commit/26740cb12616c3ebf02be9aa8f8031187a43bd95), [`cb2fd26`](https://github.com/emdash-cms/emdash/commit/cb2fd269ec40de608a6e843239f310d245e98059), [`043a0e6`](https://github.com/emdash-cms/emdash/commit/043a0e6453ad0c108c4ac829b61738f1249e3a3c)]:
  - @emdash-cms/internal-utils@0.1.0
  - @emdash-cms/blocks@1.8.0

## 1.7.1

### Patch Changes

- [#5226](https://github.com/emdash-cms/emdash/pull/5226) [`879b55b`](https://github.com/emdash-cms/emdash/commit/879b55b91ff8a2b5da43832599f22ee754c18791) Thanks [@emdash-autofix](https://github.com/apps/emdash-autofix)! - Fixes collection list controls and results shifting on narrow screens when the author filter loads. The author filter now reserves its space and stays disabled until author choices are available.

- [#5124](https://github.com/emdash-cms/emdash/pull/5124) [`1a8aa4d`](https://github.com/emdash-cms/emdash/commit/1a8aa4dd1d52294a0b26656ff38e7f3ae911f88a) Thanks [@SantiagoSM2000](https://github.com/SantiagoSM2000)! - Fixes the Retry button on admin error screens (shown when the admin or a page fails to load) being left-aligned instead of centered under the error message.

- [#5258](https://github.com/emdash-cms/emdash/pull/5258) [`32ad3f1`](https://github.com/emdash-cms/emdash/commit/32ad3f1b3693925089c74cf7b8865fffe4c6f505) Thanks [@khoinguyenpham04](https://github.com/khoinguyenpham04)! - Fixes the confirm button in confirmation dialogs resizing when you confirm. The button now keeps the width of its longer label, so it stays in place while the label changes to its pending text, such as "Deleting...". A label too long for a narrow dialog now ends in an ellipsis instead of running past the dialog's edge.

- [#5257](https://github.com/emdash-cms/emdash/pull/5257) [`cf135e0`](https://github.com/emdash-cms/emdash/commit/cf135e0c5a2ca6fb96d7f2f50c3ac13ca448c4c9) Thanks [@khoinguyenpham04](https://github.com/khoinguyenpham04)! - Fixes the Content Types page jumping when the list loads. While it loads, the table now holds one placeholder row for each collection the admin already knows about, sized like the real row including its description, and shows the drag hint from the start. The table's columns and the Block types section below stay in place.

- [#5254](https://github.com/emdash-cms/emdash/pull/5254) [`2ff5532`](https://github.com/emdash-cms/emdash/commit/2ff553296e70161450f9c61601a6102b3fc91e5a) Thanks [@khoinguyenpham04](https://github.com/khoinguyenpham04)! - Fixes the dashboard jumping when its data loads. While loading, the Overview card shows a row for each metric the user can see, Recent Activity reserves the 10 items it lists, and Content shows a row for each collection. The cards and plugin widgets below them now stay in place on established sites. They can still move when posts are scheduled, which adds a Scheduled metric, or when a site has fewer than 10 recent items.

- [#5231](https://github.com/emdash-cms/emdash/pull/5231) [`043c7c4`](https://github.com/emdash-cms/emdash/commit/043c7c4c3d8302e735af783d09995c2c847db8c3) Thanks [@SantiagoSM2000](https://github.com/SantiagoSM2000)! - Adds Latin American Spanish (`es-419`) translations for the rich text editor, slash menu, formatting controls, and table controls, and fixes existing mistranslations (`(optional)`, `Twitter`, `Map Authors`, and heading descriptions).

- [#5323](https://github.com/emdash-cms/emdash/pull/5323) [`8f8b573`](https://github.com/emdash-cms/emdash/commit/8f8b5736df32f3794824223a2e3f5f6689209d40) Thanks [@Stormster](https://github.com/Stormster)! - Updates the Latin American Spanish (`es-419`) admin translation to address you informally (tú) everywhere, so older strings that used the formal "usted" no longer sit beside newer "tú" strings on the same screen, and fixes two remaining "usted" strings in the Spanish (`es-ES`) translation.

- [#5234](https://github.com/emdash-cms/emdash/pull/5234) [`5f8addc`](https://github.com/emdash-cms/emdash/commit/5f8addc14bb60f786dda729fa4cda5233720825d) Thanks [@otsolap](https://github.com/otsolap)! - Adds a Finnish (Suomi) translation catalog for the admin UI. Finnish is not yet selectable in the admin language switcher; it will appear there in a future release.

- [#5170](https://github.com/emdash-cms/emdash/pull/5170) [`b31f559`](https://github.com/emdash-cms/emdash/commit/b31f55933a344c5d30617b42c06027a2ef8e8951) Thanks [@theshubh77](https://github.com/theshubh77)! - Completes and standardizes Hindi (`hi`) admin UI translations across editorial and public comment moderation, visual editing toolbar labels, co-editing, admin roles, site import/export transfers, media usage tracking, calendar scheduling, content relations, passkey setup, SMTP email settings, and block/table editors.

- [#5230](https://github.com/emdash-cms/emdash/pull/5230) [`377df25`](https://github.com/emdash-cms/emdash/commit/377df257ac6e1ae376441b95eed9a817a12e8eb3) Thanks [@Zahid09987](https://github.com/Zahid09987)! - Updates Indonesian (`id`) admin translations for dashboard overview labels, content type sidebar ordering, field character limits, device authorization, and visual editing selection comments.

- [#5252](https://github.com/emdash-cms/emdash/pull/5252) [`3586a70`](https://github.com/emdash-cms/emdash/commit/3586a70444452811e6a7c4783e591c1b94078f4e) Thanks [@Yusaku01](https://github.com/Yusaku01)! - Updates Japanese admin translations for the dashboard, content type sidebar ordering, text fields and character limits, device authorization, and visual editing comments.

- [#5255](https://github.com/emdash-cms/emdash/pull/5255) [`a9a25a6`](https://github.com/emdash-cms/emdash/commit/a9a25a6a6db257f2d4382b410fac6c6f5e9dd665) Thanks [@khoinguyenpham04](https://github.com/khoinguyenpham04)! - Fixes media jumping in the Media Library and the media picker while folders load. Both now show one loading indicator until they know whether folders come first, so media appears in its final position. The Media Library keeps its toolbar while media loads, and searching keeps the current folders on screen, but not clickable, until the new results arrive.

- [#5256](https://github.com/emdash-cms/emdash/pull/5256) [`f6bdc6d`](https://github.com/emdash-cms/emdash/commit/f6bdc6d0bf4f34a4ab0f31be6267b30cfc0914dd) Thanks [@khoinguyenpham04](https://github.com/khoinguyenpham04)! - Fixes content jumping when the General, SEO, Backups, Plugins and Redirects pages finish loading. The Save button shows, disabled, while settings load, Backups keeps the button's space when no backup storage is configured, the Plugins header shows its description and reserves its plugin count and a row for its actions, and the Redirects tab reserves its count badge. On phones narrower than about 380 px, or with longer translations, the Plugins actions can still wrap to a second line when both the Registry link and Check for updates show. A Redirects count of 10 or more still widens its badge slightly.

- [#5286](https://github.com/emdash-cms/emdash/pull/5286) [`227ff67`](https://github.com/emdash-cms/emdash/commit/227ff673116ff3a57598db2b0ad3accec5ef1cfd) Thanks [@angristan](https://github.com/angristan)! - Omits client-only `react-day-picker/locale/*` calendar locales from SSR server bundles, and prunes excluded `react-day-picker/locale/*` chunks from client builds when `admin.locales` is configured.

- [#5298](https://github.com/emdash-cms/emdash/pull/5298) [`42f4f7f`](https://github.com/emdash-cms/emdash/commit/42f4f7fe12eab98aeb9ef651cd0141a1c6295508) Thanks [@ascorbic](https://github.com/ascorbic)! - Updates co-editing presence so a user with no display name appears to others in the room as "Unnamed user", in each viewer's admin language, instead of by their email address. Give users a display name to have them shown by name.

- [#5217](https://github.com/emdash-cms/emdash/pull/5217) [`ad0e396`](https://github.com/emdash-cms/emdash/commit/ad0e39674144a7291652fc0d9da6780894a1e5cb) Thanks [@SantiagoSM2000](https://github.com/SantiagoSM2000)! - Fixes duplicate entries in revision history when publishing an unmodified draft. **Publish now** in the admin no longer saves first when there are no unsaved edits, and a content update (`PUT /_emdash/api/content/:collection/:id`) whose fields, slug, and reference selections match the current draft no longer creates a revision or stages a draft on a published entry. A manual save that matches an existing autosave now keeps that autosave revision instead of adding a copy.

- [#5262](https://github.com/emdash-cms/emdash/pull/5262) [`01b7bc8`](https://github.com/emdash-cms/emdash/commit/01b7bc8187ccfc6744fdef4b857010acd2e4cd45) Thanks [@kegren](https://github.com/kegren)! - Translates the Swedish admin strings added in 1.6 and 1.7, including editorial comments, comments in visual editing, bulk publishing and the dashboard overview.

- [#5238](https://github.com/emdash-cms/emdash/pull/5238) [`673039f`](https://github.com/emdash-cms/emdash/commit/673039f121def3949ec66b0a2ae41a075ae1c395) Thanks [@emdash-autofix](https://github.com/apps/emdash-autofix)! - Fixes top-level boolean fields in the content editor toggling when clicking or tapping empty space after the label. Only the switch and its label now toggle the value.

- [#5283](https://github.com/emdash-cms/emdash/pull/5283) [`dc2600a`](https://github.com/emdash-cms/emdash/commit/dc2600a5e178e56fb433dd7ac4d8973c4d71f90a) Thanks [@emdash-autofix](https://github.com/apps/emdash-autofix)! - Fixes plugin cards overflowing on narrow screens so plugin settings, pages, enable/disable switches, and details controls remain visible.

- [#5239](https://github.com/emdash-cms/emdash/pull/5239) [`9eea223`](https://github.com/emdash-cms/emdash/commit/9eea2233d3295ebdf7d5127e2a11fa0a80d69fde) Thanks [@emdash-autofix](https://github.com/apps/emdash-autofix)! - Fixes saving a new entry when its automatically filled slug matches an existing entry, whether active or in the trash. Untouched new-entry slugs are now allocated by the server, which appends a numeric suffix on collision instead of returning a save error. Manually edited slugs and existing entries keep their previous behavior, and trashed entries retain their original slugs for restore.
- Updated dependencies []:
  - @emdash-cms/blocks@1.7.1

<!-- emdash-changelog-archive: ./changelog/1.4.0-to-1.5.0.md -->

## 1.7.0

### Minor Changes

- [#4686](https://github.com/emdash-cms/emdash/pull/4686) [`91dfa31`](https://github.com/emdash-cms/emdash/commit/91dfa31364fd3e13f67c9cc826b6574c83792c71) Thanks [@ascorbic](https://github.com/ascorbic)! - Adds editorial comments: threads that staff leave on an entry while reviewing it, separate from the public comments visitors post.
  
  A thread points at the whole entry, a field, a Portable Text block, or a range of text in a block, and holds a conversation that can be resolved and reopened. Threads are private to staff and never appear on the site.
  
  In the entry editor, select text in any Portable Text field and choose **Comment** in the formatting toolbar, or press ⌘⌥M (Ctrl+Alt+M), to start a thread beside it. To comment on an image, embed, divider or other non-text block, choose **Comment** in its block menu (or, without edit access, select the block and choose **Comment** in the toolbar above it), and to comment on a whole field, use the comment button at the end of the field's label row. The comment button in the editor bar, just before the settings panel toggle, shows or hides the margin and shows how many threads are open. Commenting needs no edit access: Contributors who can't edit an entry, and anyone viewing an entry while someone else holds its edit lock, can still select text and comment. Commented text stays highlighted as you edit, and a thread whose text was deleted is listed as detached with the text it referred to. Links of the form `?thread=<id>` open the editor with that thread selected and its text in view, and **Go to text** on an open thread selects the text it refers to.
  
  The API lives under each entry, at `/_emdash/api/content/{collection}/{id}/threads`, with routes to list and start threads, reply, edit and delete comments, resolve and reopen threads, and store anchors after the entry's content changes. Each thread and comment in a response carries `can` flags that say what the caller may do with it.
  
  #### Mentions and email
  
  Type `@` in a comment to mention someone who can take part in threads. A comment body stores each mention as `<@USER_ID>`, and every thread in a response lists the users it mentions under `mentions`, with their current names, so a renamed user shows the new name. `GET …/threads/mentionable?q=` returns up to 10 people to mention, matched by display name, without email addresses. A new comment, or an edit that adds a mention, fails with `VALIDATION_ERROR` when it mentions a user who doesn't exist or can't take part. Mentions already in a comment don't stop it being edited.
  
  When the site has an email provider, a new comment emails the people it mentions, the thread's creator and the authors of its earlier comments that weren't deleted, except its own author, anyone who can no longer take part, and users whose email address isn't verified. Editing a comment to mention someone new emails only that person. The email has the entry's title, an excerpt of the comment and a link to the thread. Without an email provider, nothing is sent, and the comment is still saved. See [Comment on an entry](https://docs.emdashcms.com/guides/working-with-content/#comment-on-an-entry) for mentions and comment emails.
  
  #### MCP tools
  
  AI agents can review entries through five MCP tools: `editorial_thread_list`, `editorial_mentionable_list`, `editorial_thread_create`, `editorial_comment_create` and `editorial_thread_resolve`. A token needs the `content:read` scope for `editorial_thread_list` and `editorial_mentionable_list`, and the `content:write` scope for the other three. `editorial_mentionable_list` finds the user IDs that comment bodies mention as `<@USER_ID>`. The user behind the token needs the `editorial:comment` and `content:read_drafts` permissions for every tool.
  
  `editorial_thread_create` starts a thread on the whole entry, or on one field when you pass `field`. To comment on specific text, pass `field` and the exact `quote`, with optional `prefix` and `suffix` to tell repeated text apart. The tool finds the quote in the entry's current draft. Passing `prefix` or `suffix` without `quote` fails with `VALIDATION_ERROR`.
  
  #### Visual editing
  
  Editors can review threads on the site itself. In edit mode, each element bound with `{...entry.edit}` or `{...entry.edit.field}` shows a badge with the number of its open threads; threads on text and blocks in a field count toward that field's badge, and threads on a field the page doesn't show count toward the entry's badge. Hover over or tab to a bound element to show its comment button, which opens a popover where you can reply, resolve a thread you're allowed to resolve, follow **Open in admin**, and start a new thread on the entry or field.
  
  A Portable Text field rendered with `<PortableText>` in edit mode gets a badge of its own even when no element around it is bound with `{...entry.edit.field}`. Its text and block threads are highlighted in the page editor, and clicking a highlight opens a popover next to it with just the threads on that text while the cursor stays in the text, and the field's badge still lists all of them; press ⌘⌥M (Ctrl+Alt+M) in a highlight to move to its reply box instead. To start a thread on text, select it and choose **Comment** in the formatting toolbar, or press ⌘⌥M (Ctrl+Alt+M). When you edit text that a thread points at, the thread moves with it on the next save. The page editor now keeps each block's `_key` when it saves, instead of giving every block a new one, so links to a block from comments and other content survive edits made on the page.
  
  The toolbar loads threads with one request per entry on the page, at most four at a time, and only for signed-in users in edit mode who can take part in threads. The popover's code loads the first time someone opens it, from the editor-only `/_emdash/visual-editing/comments` page, which the site's Astro build bundles with `@astrojs/react`, as it does the inline editor. Pages for logged-out visitors don't change.
  
  #### Permissions
  
  Two permissions are new in `@emdash-cms/auth`. Every editorial route also needs `content:read_drafts`.
  
  - `editorial:comment` (Contributor and above): read threads, start them, and reply.
  - `editorial:manage` (Editor and above): resolve, reopen and delete any thread, and delete anyone's comment.
  
  A thread's creator may also resolve and reopen it, and so may the entry's author when they hold `content:edit_own`. A creator may delete their own thread until someone else replies, and only a comment's author may edit it. Storing recomputed anchors needs edit access to the entry and its current `_rev`.
  
  New playground sessions open with example threads on the "Building for the Long Term" post, from a demo reviewer, so visitors can reply, resolve and add their own.
  
  #### Upgrading
  
  A migration adds two tables, `_emdash_editorial_threads` and `_emdash_editorial_comments`. Threads stay while an entry is in the trash, where their comments and threads can still be deleted but not added, edited, resolved or moved, and are deleted with the entry or its collection. Site transfer leaves them out.

### Patch Changes

- [#5189](https://github.com/emdash-cms/emdash/pull/5189) [`1168a73`](https://github.com/emdash-cms/emdash/commit/1168a730b2697000a2a63082b48cf297a53989d2) Thanks [@khoinguyenpham04](https://github.com/khoinguyenpham04)! - Fixes a memory leak in the admin's rich text editor. Once Backspace removed an empty line after an image, divider or embed, the editor stayed in memory after you left the entry, along with its content, its undo history and, with collaborative editing, its shared document. A long admin session used more memory with each entry edited that way.

- [#4982](https://github.com/emdash-cms/emdash/pull/4982) [`7954e27`](https://github.com/emdash-cms/emdash/commit/7954e279c78693061257c16bc3be497bd199062c) Thanks [@khoinguyenpham04](https://github.com/khoinguyenpham04)! - Fixes admin copy in three places, and the direction of empty text boxes in right-to-left languages:
  
  - The field dialog labels the length limits of Short Text, Long Text and Slug fields "Minimum characters" and "Maximum characters", instead of "Min Length" and "Max Length" with no unit.
  - Empty Long Text fields say "Enter plain text..." instead of "Enter markdown content...", since Long Text stores plain text. Empty Short Text fields now say "Enter text...".
  - In right-to-left admin languages, empty Short Text and Long Text boxes line up with the page, so their placeholder sits on the right edge until you type. Slug fields stay left-to-right, like the built-in slug box, and have no placeholder.
  - The Content Types page says that dragging sets the default order of content types in the sidebar. The order applies to everyone. A personal order set in Settings → Sidebars still takes precedence.

- [#5006](https://github.com/emdash-cms/emdash/pull/5006) [`6396118`](https://github.com/emdash-cms/emdash/commit/6396118f4a77df97e31ebdc42b719ef07a808535) Thanks [@khoinguyenpham04](https://github.com/khoinguyenpham04)! - Updates the admin **Dashboard** so it stays readable on sites with many collections, long titles, or a phone-sized screen:
  
  - The counts sit in one **Overview** card, with digit grouping for your language (for example 20,969).
  - **Recent Activity** is the main column. Its collection and time columns line up across rows, and the collection column is hidden when the site has only one collection.
  - **Content** moves to a side column on wide screens, so a short collection list no longer leaves an empty card.
  - Plugin dashboard widgets declared with `size: "third"` sit in the side column on wide screens. All other widgets, including those with no `size`, take the full width of the main column.
  - With more than three collections, the first two **New** buttons stay and the rest move into a **More** menu.
  - Collections with no entries say **No entries**.
  - Long lists of collections and of failed scheduled publishes collapse behind a **Show more** button.
  - On phones, failed scheduled publishes stack their reason and **Dismiss** button instead of pushing them off-screen.
  - In the Arabic admin, English titles are cut off at their end rather than their start.

- [#5035](https://github.com/emdash-cms/emdash/pull/5035) [`64df16d`](https://github.com/emdash-cms/emdash/commit/64df16d8393762d7444a96219fbbd4ca4edef308) Thanks [@danielmlr](https://github.com/danielmlr)! - Fixes admin labels that a language couldn't translate differently from another label with the same English word: the **Select** field type (shared with the **Select** button), the **Admin** sidebar heading (shared with the **Admin** user role), and **Authors** for user accounts on the site import review (shared with plugin **Authors**). Each can now be translated on its own, and shows in English until a language translates it.

- [#5087](https://github.com/emdash-cms/emdash/pull/5087) [`368b3e8`](https://github.com/emdash-cms/emdash/commit/368b3e865e92e9be1b1163f0ec603d550b01b520) Thanks [@ascorbic](https://github.com/ascorbic)! - Fixes plugin README rendering in the admin so HTML written after an unclosed inline `<kbd>`, `<code>`, `<pre>` or `<script>` tag shows as text instead of being rendered. Links in a README always open in a new tab with `rel="noopener noreferrer"`, and links that aren't `http` or `https` render as plain text.

- [#4824](https://github.com/emdash-cms/emdash/pull/4824) [`d717fd6`](https://github.com/emdash-cms/emdash/commit/d717fd64faaf2fce87ebfaa532fe57406e3bf14b) Thanks [@khoinguyenpham04](https://github.com/khoinguyenpham04)! - Updates co-editing and **Revisions** to color each person from their generated avatar, so someone without a profile picture looks the same in the editor bar, in rich text and in revision history.
  
  - The avatars in the editor bar show the person's profile picture or generated avatar instead of their initials on a flat color.
  - A person's caret, selection and the name flag over their caret take one color from their generated avatar, and their name on a field label uses the same flag. People with a profile picture get the color of their generated avatar too. Flags are a soft gradient of darker shades of that color, so white names stay readable in light and dark mode. In dark mode, carets in the darker colors are a little lighter, so they stay visible on table headers and code blocks.
  - **Revisions** marks a version's dot and changes in the color of the person who made it.
  - People whose generated avatars share a palette share a color, and their names tell them apart. Before, co-editing gave the people in an entry different colors from a set of four.
  - Rich text fields have 4 px more room above the first line, so a co-editor's name there stays clear of the toolbar.
  
  #### Generated avatars change once
  
  Generated avatars now come from 18 palettes instead of 12, in two lightnesses, so people in the same entry look alike less often. A user's palette is chosen from their user ID and the number of palettes, and none of the old colors remain, so every user without a profile picture gets a different generated avatar after this upgrade. It then stays the same. Profile pictures are unaffected.

- [#5133](https://github.com/emdash-cms/emdash/pull/5133) [`c78e210`](https://github.com/emdash-cms/emdash/commit/c78e210cee2e68b9f7d28fc91cbf58222812af14) Thanks [@justincavery](https://github.com/justincavery)! - Fixes decimal validation for `number_input` in Block Kit forms and sandboxed field widgets. Values such as `5.25` without a minimum and `5.00` with a minimum of `0.01` now save. Sandboxed field widgets also enforce their declared `min` and `max` bounds.

- [#4981](https://github.com/emdash-cms/emdash/pull/4981) [`6eb4bd6`](https://github.com/emdash-cms/emdash/commit/6eb4bd611954594a17902ff893bff5aaa4ac8604) Thanks [@khoinguyenpham04](https://github.com/khoinguyenpham04)! - Fixes alignment and layout shifts in the blocks UI. An empty blocks field now lines up **No blocks yet** with the **Add block** label, and the first block takes the message's place without changing the **Add block** row. In a blocks field's settings, ticking a block type under **Allowed block types** no longer makes its card taller, and each card's version line now starts under the block type's name.

- [#5179](https://github.com/emdash-cms/emdash/pull/5179) [`58c4c33`](https://github.com/emdash-cms/emdash/commit/58c4c3394b704c4eea8b83fa27aacba96b37f1d0) Thanks [@khoinguyenpham04](https://github.com/khoinguyenpham04)! - Fixes co-editing losing or doubling text in a rich text block that people edit at the same time. It happened when two people started typing into the same empty block at the same moment, whether they kept typing or a third person typed into it, and when one person's change added or removed a line break near text another person was typing.

- [`00367c1`](https://github.com/emdash-cms/emdash/commit/00367c12f4494f34b09ec97de7f42cbbabce5ff5) Thanks [@ascorbic](https://github.com/ascorbic)! - Changes `GET /_emdash/api/content/{collection}/authors` so it includes each author's `email` only for callers who hold `users:read` (admins), and for API tokens only when they also carry the `admin` scope. Contributors, authors, editors and narrower tokens receive `id`, `name` and `avatarUrl`. The content list's author filter labels an author with no name "Unnamed user".
  
  If you call the exported `handleContentAuthors` directly, it now omits `email` unless you pass `{ includeEmail: true }`.

- [#4956](https://github.com/emdash-cms/emdash/pull/4956) [`1bdcfa8`](https://github.com/emdash-cms/emdash/commit/1bdcfa825066f96ca0d0218ffcf7b0118b141a07) Thanks [@emdash-autofix](https://github.com/apps/emdash-autofix)! - Fixes the media picker layout on phones with a two-column thumbnail grid, more room for scrolling results, and evenly stacked source controls instead of an upload button wrapping on its own.

- [#4924](https://github.com/emdash-cms/emdash/pull/4924) [`45b3873`](https://github.com/emdash-cms/emdash/commit/45b3873d4c7ef7b3634ed279aa09f6a70d38524c) Thanks [@danielmlr](https://github.com/danielmlr)! - Fixes the rich text editor's slash menu listing nothing for `/section`, `/video` or `/iframe` when the admin language translates the command's name, such as "Abschnitt" in German or "Vidéo" in French. These commands now match their English names in every admin language, as the guides describe.

- [#5105](https://github.com/emdash-cms/emdash/pull/5105) [`c0dd209`](https://github.com/emdash-cms/emdash/commit/c0dd209dc920b5e81fcbfe9e1380e6069b035dc2) Thanks [@ascorbic](https://github.com/ascorbic)! - Shows the whole value when you review a sandboxed plugin's proposed editor changes. "Before" and "After" previously showed only the text of a rich text field, cut at 160 characters, so an added HTML block, image or embed, a changed link, a formatting change, or an edit further down did not appear. The review now shows plain paragraphs as text and every other block in full, including headings, lists, bold or italic text and links, and shows other values in full instead of truncating them.

- [#5177](https://github.com/emdash-cms/emdash/pull/5177) [`92e81a8`](https://github.com/emdash-cms/emdash/commit/92e81a8705a83ceaa6424a8545a49e6c88e9aabc) Thanks [@zaochih](https://github.com/zaochih)! - Gives the editorial comment buttons, menu item, and composer their own translation context, so translators can label them differently from visitor comments.

- [#5212](https://github.com/emdash-cms/emdash/pull/5212) [`060e7e7`](https://github.com/emdash-cms/emdash/commit/060e7e7c512792c59e595ff33f86c26def0ab32e) Thanks [@khoinguyenpham04](https://github.com/khoinguyenpham04)! - Updates the editorial comments UI so the page editor and the admin match. Each comment shows the person's photo or generated avatar with their name and time on one line, long threads collapse their middle replies, and the reply box keeps its send button in place. Opened from highlighted text, the page editor's comments popover no longer repeats the field name or the quoted text, and it fits short screens and long names.

- [#5171](https://github.com/emdash-cms/emdash/pull/5171) [`e138e21`](https://github.com/emdash-cms/emdash/commit/e138e21b200fd39d4940f61e3b590bfb6689e5f0) Thanks [@theshubh77](https://github.com/theshubh77)! - Completes English (UK) (`en-GB`) admin UI translations for newly extracted strings, applying British spelling updates (`analyse`, `authorise`, `capitalisation`, `centre`, `customise`, and `recognised`) across editorial, visual editing, transfer, block editor, and settings views.

- [#5036](https://github.com/emdash-cms/emdash/pull/5036) [`933e2ee`](https://github.com/emdash-cms/emdash/commit/933e2eece85bed90331b48169a6fc6bf8aaff0f9) Thanks [@SantiagoSM2000](https://github.com/SantiagoSM2000)! - Adds Latin American Spanish (`es-419`) translations for the admin Calendar view, including month and agenda navigation, entry states, detail panel, scheduling actions, and error notices.

- [#5108](https://github.com/emdash-cms/emdash/pull/5108) [`4b6bcbe`](https://github.com/emdash-cms/emdash/commit/4b6bcbe0f6e91acd3b32d5826b57835aaa886826) Thanks [@SantiagoSM2000](https://github.com/SantiagoSM2000)! - Adds Latin American Spanish (`es-419`) translations for the content editor, content settings panel, and content list, and fixes existing mistranslations (`Retry`, `Saving...`, `OG Image`, `Preview`, `Schedule`, `Locale`, `Trash`).

- [#5042](https://github.com/emdash-cms/emdash/pull/5042) [`5030c20`](https://github.com/emdash-cms/emdash/commit/5030c20b9b68b2c0ef135b1186ef9af5cfa86f84) Thanks [@ascorbic](https://github.com/ascorbic)! - Fixes field links from the site (`?field=`) sometimes losing focus and collapsing the linked block when the entry's co-editing room joined after the editor appeared. The editor now waits for the first room join to finish before it goes to the linked field. If the room is full or busy, the editor goes to the field right away in the read-only view instead of waiting for a retry to get in.

- [#4306](https://github.com/emdash-cms/emdash/pull/4306) [`0917f1b`](https://github.com/emdash-cms/emdash/commit/0917f1b8e1e8d9a526d1243273240bab04f57fd3) Thanks [@iNerdStack](https://github.com/iNerdStack)! - Fixes the WordPress plugin import review screen so it lists the source site's navigation menus, letting you see which menus will be imported before running the import. Reports skipped menus when a same-named menu already exists, so the import result shows how many were created vs. skipped instead of silently dropping them.

- [#5174](https://github.com/emdash-cms/emdash/pull/5174) [`83c764e`](https://github.com/emdash-cms/emdash/commit/83c764e41e9b96421169e094a6040d7ec242f3bd) Thanks [@danielmlr](https://github.com/danielmlr)! - Completes the German admin translations so German-speaking editors see localized text in editorial comments, both in the content editor and in visual editing on the site: threads, replies, mentions, resolving, deleting, and their error and notice messages. The field-type picker now names the single-choice field "Einfachauswahl", and the media picker's Select button reads "Auswählen" instead of "Einfachauswahl". The remaining WordPress import and site transfer texts are translated too.

- [#5073](https://github.com/emdash-cms/emdash/pull/5073) [`0503743`](https://github.com/emdash-cms/emdash/commit/05037432e4a08b4d320e0f9ee262809b39fafd72) Thanks [@NickDimitratos](https://github.com/NickDimitratos)! - Adds the Greek (`el`) admin translation catalog and calendar localization. Greek will appear in the language picker once a maintainer enables it after review.

- [#5149](https://github.com/emdash-cms/emdash/pull/5149) [`bb86431`](https://github.com/emdash-cms/emdash/commit/bb8643161898ea7b0934fcb847c0edd9710724a1) Thanks [@CacheMeOwside](https://github.com/CacheMeOwside)! - Translates Hindi admin strings for co-editing presence, sync status, and sidebar customization. Hindi now uses transliterated terms for "collection" and "visitors" across the admin.

- [#5118](https://github.com/emdash-cms/emdash/pull/5118) [`3c64f9b`](https://github.com/emdash-cms/emdash/commit/3c64f9bbe2d0eebc3e2b20492ae2ff9a79ecfa59) Thanks [@ascorbic](https://github.com/ascorbic)! - Fixes isolated HTML blocks seeing the full address of the page they are on, including its query string and fragment, when the block's JavaScript removes the frame's `<base>` element. `document.baseURI` in an isolated block is now always the site's root address, in the admin preview as well as on the site.
  
  The block's document now sits in a second sandboxed frame inside the block's frame. Blocks render, resize and open links as before. A few details change:
  
  - **Block JavaScript:** `parent` is now the outer frame, so it is no longer the same as `top`, and `document.referrer` is empty. Send messages to the page with `parent.postMessage()`, not `top.postMessage()`: the outer frame passes them on, and the site only accepts messages from it. Messages from the page arrive with the outer frame as `event.source` and an `origin` of `"null"`.
  - **Sites with a content security policy:** if the policy blocks the block's styles, the block's content stays 150 pixels tall even if your site's styles make the frame taller. If the policy sets `base-uri 'none'`, isolated blocks don't load; allow `'self'` in `base-uri` to show them.
  - **Browser tests:** a test that looks inside an isolated block needs one more frame step, such as `page.frameLocator("iframe[data-emdash-html-block]").frameLocator("iframe")`.
  - **`buildHtmlBlockFrame()`** from `@emdash-cms/admin/html-block` accepts an optional `title` for the inner frame.

- [#5201](https://github.com/emdash-cms/emdash/pull/5201) [`9b494e0`](https://github.com/emdash-cms/emdash/commit/9b494e0ca11a732dc1a95e21a3a96373ca3c7ccd) Thanks [@Zahid09987](https://github.com/Zahid09987)! - Updates the Indonesian (`id`) admin catalog to translate the editorial "Comment" action label in the content editor and margin comments panel.

- [#5169](https://github.com/emdash-cms/emdash/pull/5169) [`e33afbe`](https://github.com/emdash-cms/emdash/commit/e33afbe06abe06f8f7c2dda9fefe30acf2a6f35e) Thanks [@Zahid09987](https://github.com/Zahid09987)! - Updates Indonesian (`id`) admin translations for editorial comments, visual editing comment overlays, text selection actions, and WordPress import connection errors.

- [#5153](https://github.com/emdash-cms/emdash/pull/5153) [`4874deb`](https://github.com/emdash-cms/emdash/commit/4874deba00335977a6636e2fba45416e6bdd2b30) Thanks [@ascorbic](https://github.com/ascorbic)! - The visual editor now reads and saves rich text with the admin editor's schema and converter, so a Portable Text field saves the same way from either editor. When you edit on the page, spans and link definitions keep their `_key`s (as blocks already did). Tables, galleries, embeds, videos and plugin blocks still show as placeholders to edit in the admin, and they save the way the admin editor saves them. If a field contains a table the admin editor can't open, the visual editor says so instead of loading the field.
  
  Both editors now keep the `_key`, dimensions, display size, alignment, link and blur placeholder (`blurhash` and `dominantColor`) of an image block stored with only a `url` and no `asset`, such as imported content. Before, the admin editor dropped them on save.

- [#5165](https://github.com/emdash-cms/emdash/pull/5165) [`af15970`](https://github.com/emdash-cms/emdash/commit/af1597026064cc71290309ae02ae961e85fd9d26) Thanks [@Yusaku01](https://github.com/Yusaku01)! - Updates Japanese admin UI translations for WordPress import messages, the sidebar admin navigation group, site transfer author records, and the select field type.

- [#5202](https://github.com/emdash-cms/emdash/pull/5202) [`17b2b2d`](https://github.com/emdash-cms/emdash/commit/17b2b2d6697f5698be0bbe228014d0e8c49e4625) Thanks [@Yusaku01](https://github.com/Yusaku01)! - Updates Japanese admin UI translations for editorial comments and visual editing comment controls.

- [`ef0e581`](https://github.com/emdash-cms/emdash/commit/ef0e5816fcf60e50bf20b43c07c841479262de89) Thanks [@ascorbic](https://github.com/ascorbic)! - Updates the OAuth consent page at `/_emdash/oauth/authorize` and the device authorization page in the admin. The Approve and Authorize buttons now respond only after the page has been visible and in focus for one second; a bar fills the button while it waits, and Deny works at once. On the consent page, the delay comes from a script served by the site at `/_emdash/oauth/authorize-guard`, and the page's `Content-Security-Policy` allows only same-origin scripts. If that script cannot run, Approve stays disabled and the page says the script is needed. A consent form opened before a different user signs in on the same browser is rejected; reload the page to get a fresh one. The consent page can no longer be displayed inside a frame, and its form is accepted only when the browser submits it from the consent page on the same site. A script that posts the consent form directly must send the site's `Origin` header. A site behind a proxy that terminates HTTPS must set `siteUrl` (or `EMDASH_SITE_URL`) to its public address, or the form is rejected as cross-origin.

- [#4768](https://github.com/emdash-cms/emdash/pull/4768) [`b843b56`](https://github.com/emdash-cms/emdash/commit/b843b564973a5e862e628d9ac7b6a116eff9378c) Thanks [@danielmlr](https://github.com/danielmlr)! - Fixes **Plugins** and plugin registry pages offering Editors buttons that only an administrator can use. Editors still see the installed plugins and registry listings, but no longer see the controls to enable, disable, update, configure, uninstall or install a plugin, which always failed with a permissions error for them. The switch for a plugin's MCP tools still shows Editors whether the tools are on, but they can't change it.

- [#5156](https://github.com/emdash-cms/emdash/pull/5156) [`96a63c9`](https://github.com/emdash-cms/emdash/commit/96a63c9b2496f92b88e111a7493ee199d21fd226) Thanks [@danielmlr](https://github.com/danielmlr)! - Fixes **Preview** in the content editor showing the previously saved version when clicked right after an edit in single-editor mode. The preview tab now loads once the edit has saved.

- [#5158](https://github.com/emdash-cms/emdash/pull/5158) [`a397efc`](https://github.com/emdash-cms/emdash/commit/a397efc5708f812acf6a3d78f82680069afe676d) Thanks [@khoinguyenpham04](https://github.com/khoinguyenpham04)! - Fixes links into the public site on sites that set Astro's `base` (for example `/blog`). These links now include the base instead of 404ing:
  
  - Preview links from the admin and the preview URL API, when they come from the collection's URL pattern or the default `/{collection}/{id}` path. A `pathPattern` in the request or `EMDASH_PREVIEW_PATH_PATTERN` is still used exactly as given.
  - Menu items that point to content, taxonomy terms, and collection archives. Custom menu URLs are unchanged.
  - The admin's View Site, Live View, View published, and calendar View live links.
  - Links you insert with the editor's link picker from now on. Links already saved in your content keep their old paths.
  - URLs returned by the plugin content API's `getPublicUrl()`, for trusted and sandboxed plugins.
  
  If you worked around this, remove the workaround after upgrading, or the base will appear twice:
  
  - A base written into a collection's URL pattern.
  - A template that puts the base in front of `item.url` from `getMenu()`.
  - A plugin that adds the base to what `getPublicUrl()` returns.

- [#5060](https://github.com/emdash-cms/emdash/pull/5060) [`afdf4c3`](https://github.com/emdash-cms/emdash/commit/afdf4c31c22fa32685e195c9c16e6f4e64f56c47) Thanks [@emdash-autofix](https://github.com/apps/emdash-autofix)! - Fixes extending a saved link over adjacent text producing separate links on the rendered page. Saving now joins adjacent link spans with equivalent options while preserving stored link keys where possible. Existing split links are repaired the next time the content is edited and saved; links separated by unlinked text or with different options remain distinct.

- [#5191](https://github.com/emdash-cms/emdash/pull/5191) [`facf797`](https://github.com/emdash-cms/emdash/commit/facf797e7aa50ecc98b14ed45d05834edea0ed4e) Thanks [@emdash-autofix](https://github.com/apps/emdash-autofix)! - Fixes plugin block dialogs opening without focusing their first field, so typing and pasting go into the dialog instead of the editor behind it.

- [`c5877be`](https://github.com/emdash-cms/emdash/commit/c5877be40fb3351bff47e5ce5be41c439ab4f559) Thanks [@ascorbic](https://github.com/ascorbic)! - Changes which redirects plugin routes declared with `response: "raw"` can return. A redirect can no longer make the browser repeat a request other than `GET` or `HEAD`: EmDash now answers `500` when a raw route returns `307` or `308` with a `Location` header for such a request, or `301` or `302` for a request other than `POST`.
  
  If a raw route redirects after a form submission or other write, return `303 See Other` instead. The browser follows it with `GET`. Redirects in response to `GET` and `HEAD` requests are unchanged.
  
  The Portable Text block editor no longer follows redirects when it loads select options from a plugin's `optionsRoute`. The route must answer with the options directly. The editor also requests options only when `optionsRoute` is a valid plugin route name, such as `forms/list`, that stays inside the plugin's own routes, and when the plugin ID contains only lowercase letters, digits, `_` and `-`. Otherwise it sends no request and shows the field's static `options`.

- [#5123](https://github.com/emdash-cms/emdash/pull/5123) [`29caf9c`](https://github.com/emdash-cms/emdash/commit/29caf9c6acee7ba090040cafcb47647fa7c3213a) Thanks [@ascorbic](https://github.com/ascorbic)! - Fixes the **404 Errors** tab creating a pattern redirect from a logged path that contains brackets. "Mark as Gone (410)" on a row such as `/posts/[slug]` used to create a pattern rule that answered `410 Gone` for every post, and "Create redirect" prefilled the same pattern. Both actions now percent-encode the brackets (`/posts/%5Bslug%5D`), so the rule matches only the path that was logged. Patterns typed into the redirect form work as before.

- [#5188](https://github.com/emdash-cms/emdash/pull/5188) [`5409819`](https://github.com/emdash-cms/emdash/commit/5409819354b5e8544be52cf277cf5ffe0431b5d1) Thanks [@emdash-autofix](https://github.com/apps/emdash-autofix)! - Fixes Cmd/Ctrl+S in the content editor to save pending changes instead of opening the browser's Save Page dialog.

- [#5003](https://github.com/emdash-cms/emdash/pull/5003) [`87b8b0d`](https://github.com/emdash-cms/emdash/commit/87b8b0dc35abf8c7c576afdf70213e7880269a8f) Thanks [@emdash-autofix](https://github.com/apps/emdash-autofix)! - Fixes gallery blocks overflowing the admin editor when an image has a long caption. Columns stay evenly sized and long captions truncate with an ellipsis.

- [#5047](https://github.com/emdash-cms/emdash/pull/5047) [`35ffffb`](https://github.com/emdash-cms/emdash/commit/35ffffbe83ad33f7cb77541fa272937684c96331) Thanks [@emdash-autofix](https://github.com/apps/emdash-autofix)! - Fixes the menu editor's Add Content picker showing entries from other locales. The picker now lists only entries in the menu's locale, so translations with the same title and slug cannot be confused. Entries without a translation in the menu's locale no longer appear in this picker.

- [#5049](https://github.com/emdash-cms/emdash/pull/5049) [`dcc6bc1`](https://github.com/emdash-cms/emdash/commit/dcc6bc1cd09c17e146d0a4d4d2e2cefb255992c1) Thanks [@dmythro](https://github.com/dmythro)! - Completes the Ukrainian admin translation, so Ukrainian-speaking editors see co-editing and presence, sidebar layout settings, SMTP email settings, site status, block fields and the content editor's new controls in Ukrainian instead of English. The content editor's back button also tells Ukrainian screen-reader users which list it returns to.

- [#5097](https://github.com/emdash-cms/emdash/pull/5097) [`c78cc4b`](https://github.com/emdash-cms/emdash/commit/c78cc4ba128de523513b9baa8c950a1227e99245) Thanks [@ascorbic](https://github.com/ascorbic)! - Fixes the WordPress import wizard accepting a "Connect with WordPress" approval that it did not start. The wizard now sends a one-time value through WordPress, and `GET /_emdash/api/import/wordpress-plugin/callback` sends the admin back to the wizard without connecting unless that value returns within ten minutes. The callback also requires the `import:execute` permission, like the other import routes. When WordPress does not approve the connection, or the approval expires, the wizard now shows a message and its starting screen so the admin can reconnect.

- [#5176](https://github.com/emdash-cms/emdash/pull/5176) [`eb02dbd`](https://github.com/emdash-cms/emdash/commit/eb02dbd338b6e91ac9c2fa96614e714fcf3e4196) Thanks [@zaochih](https://github.com/zaochih)! - Adds missing Simplified Chinese translations for editorial comments, the unpublish confirmation, bulk publish and draft confirmations, the settings panel toggle, and other recently added admin strings. Editorial comments use 批注 so they stay distinct from visitor comments (评论).
- Updated dependencies [[`c78e210`](https://github.com/emdash-cms/emdash/commit/c78e210cee2e68b9f7d28fc91cbf58222812af14), [`7afb693`](https://github.com/emdash-cms/emdash/commit/7afb6932194b93d54de7fc7ceaa1a467a1e8fea0), [`2072b22`](https://github.com/emdash-cms/emdash/commit/2072b2234d37016508ed72b958e07208f4d36775)]:
  - @emdash-cms/blocks@1.7.0

## 1.6.0

### Minor Changes

- [#4939](https://github.com/emdash-cms/emdash/pull/4939) [`a4c05ad`](https://github.com/emdash-cms/emdash/commit/a4c05ad5e12856d3f7525967e55b18cd19ac4e22) Thanks [@khoinguyenpham04](https://github.com/khoinguyenpham04)! - Adds a breadcrumb trail to the admin header on pages that sit under another page, such as **Settings › General**, **Menus › Main navigation**, **Content Types › Relations** and **Media › Product photos**. The parent crumb replaces the back buttons and links those pages had, including the media library's **Back** button and its in-page folder trail. Top-level pages and the content editor show no trail. Leaving a media folder by any route, including the browser's Back button, now keeps the library's scroll position and moves focus to its heading. On phones, **View Site** and the **Staging** badge in the header show only their icons.

- [#4626](https://github.com/emdash-cms/emdash/pull/4626) [`ac16583`](https://github.com/emdash-cms/emdash/commit/ac16583995b3e23d76c3ac67763282d9176030be) Thanks [@khoinguyenpham04](https://github.com/khoinguyenpham04)! - Adds draft access for trusted content editor panels. A native plugin's panel receives `editorDraft` beside `entry`. `editorDraft.get()` reads the values open in the editor, including unsaved changes: the field values, the slug, and the SEO title and meta description, with their definitions and a revision. `editorDraft.patch(operations, { expectedRevision })` sets or clears them in the form without saving the entry. The editor refuses the patch when any of those values changed after the revision was read. A translation or excerpt panel can therefore read the current draft and put its results back for the user to review, without overwriting edits made while it worked. The SEO panel saves patched SEO values the way it saves typed ones, so they take effect at once. `editorDraft` is `undefined` on older versions. The React admin extensions guide covers the rules and has an example.
  
  Draft patches from sandboxed editor panels and actions (`admin.editor-draft:patch`) change too:
  
  - A patched rich text field shows the patched document. Before, it kept showing the old document, and the next keystroke there wrote the old document back over the patch.
  - In collections with revisions, the first save that includes a patch keeps the draft revision it replaces, autosaves included, so the values from before the patch can be restored. With collaborative editing on, the room's saves don't keep it.
  - A sandboxed patch with rich text that the editor can't load is refused with the "Plugin changes were not applied" message, and the form is left unchanged.
  - The "Plugin changes were not applied" message shows as a toast. Before, it was a banner that stayed above the fields after the user moved on.
  
  Field descriptors in the admin manifest include the field's schema `type`, which tells apart types that share an editor `kind`, such as `slug` and `string`.

- [#4779](https://github.com/emdash-cms/emdash/pull/4779) [`8a44cde`](https://github.com/emdash-cms/emdash/commit/8a44cded4aff08f1fe135f6bfdd713b1a09d7ad1) Thanks [@khoinguyenpham04](https://github.com/khoinguyenpham04)! - Adds a **Hide settings** button at the end of the content editor's bar on screens 1024px and wider. Hiding the settings panel centers the page in the full width, and **Show settings** brings the panel back. The panel starts open, and each browser remembers the choice. A hidden panel opens on its own for image and gallery settings, and when Save is blocked by an invalid field inside it. While a version is open with the panel hidden, the bar shows the version stepper. On smaller screens, the same button replaces **Settings** in the bar and opens the panel over the page.

- [#4779](https://github.com/emdash-cms/emdash/pull/4779) [`8a44cde`](https://github.com/emdash-cms/emdash/commit/8a44cded4aff08f1fe135f6bfdd713b1a09d7ad1) Thanks [@khoinguyenpham04](https://github.com/khoinguyenpham04)! - Removes distraction-free mode from the content editor, including its button in the editor's bar and the ⌘⇧\ (Ctrl+Shift+\ on Windows and Linux) shortcut. To give the page more room on screens 1024px and wider, hide the settings panel with the toggle at the end of the bar.

### Patch Changes

- [#4626](https://github.com/emdash-cms/emdash/pull/4626) [`ac16583`](https://github.com/emdash-cms/emdash/commit/ac16583995b3e23d76c3ac67763282d9176030be) Thanks [@khoinguyenpham04](https://github.com/khoinguyenpham04)! - Fixes the content editor discarding a slug edit made while a manual save is in progress. The slug stays in the form when the saved entry reloads, and the next autosave saves it.

- [#5033](https://github.com/emdash-cms/emdash/pull/5033) [`fe19551`](https://github.com/emdash-cms/emdash/commit/fe1955143bac5f96b9bc4673a8a33955f0b6a4ce) Thanks [@SantiagoSM2000](https://github.com/SantiagoSM2000)! - Fixes the admin loading screen so the spinner is horizontally centered above the loading message instead of left-aligned.

- [#4624](https://github.com/emdash-cms/emdash/pull/4624) [`8c2ec3f`](https://github.com/emdash-cms/emdash/commit/8c2ec3f80405ce7dee7de6f0c8b9f8595d35826c) Thanks [@ferivoq](https://github.com/ferivoq)! - Adds missing Hungarian translations for the admin interface, including the content editor, media library, forms, calendar, and site transfer screens.

- [#4854](https://github.com/emdash-cms/emdash/pull/4854) [`5d446cb`](https://github.com/emdash-cms/emdash/commit/5d446cb56291359a3d1bb06d450f3ec9b39c0f28) Thanks [@khoinguyenpham04](https://github.com/khoinguyenpham04)! - Makes Enter work in admin confirmation dialogs. A confirmation for something you can undo, such as Publish now, Publish changes, Move to Trash or Restore this version, now opens with its confirm button focused, so pressing Enter confirms it. A confirmation for something permanent, such as Delete Permanently, opens with Cancel focused, so Enter closes the dialog without acting. Publishing now over a schedule and restoring a version over unsaved edits count as permanent. Unpublish in the editor and the bulk Publish and Set to draft actions in the content list now ask for confirmation too, opening on their confirm button so Enter confirms; bulk Publish and bulk Set to draft open on Cancel when a selected entry is scheduled, because both clear its schedule.
  
  The Publish and plugin Uninstall confirmations now stay open when you click outside them, like the other confirmations. Press Escape or Cancel to close them. Confirmation dialogs also leave more room between the title and the description, and less empty space above the buttons.

- [#4779](https://github.com/emdash-cms/emdash/pull/4779) [`8a44cde`](https://github.com/emdash-cms/emdash/commit/8a44cded4aff08f1fe135f6bfdd713b1a09d7ad1) Thanks [@khoinguyenpham04](https://github.com/khoinguyenpham04)! - Gives **Publish** and **Unpublish** in the content editor matching globe icons, replacing the upload arrow and the crossed-out eye.

- [#4864](https://github.com/emdash-cms/emdash/pull/4864) [`438b2f9`](https://github.com/emdash-cms/emdash/commit/438b2f91830abeec8d25dd1f5fd13e3653cf0b0a) Thanks [@emdash-autofix](https://github.com/apps/emdash-autofix)! - Fixes allowed-domain self-signup failing with "Setup already complete" when creating a passkey on a site that has finished setup.

- [#5034](https://github.com/emdash-cms/emdash/pull/5034) [`9275235`](https://github.com/emdash-cms/emdash/commit/92752351541da2237ef7a6ee3cae1ab4f82bef6c) Thanks [@danielmlr](https://github.com/danielmlr)! - Completes the German admin translations so German-speaking editors see localized text when they edit an entry together with others (save status, presence, lock and recovery notices), when they publish or set several entries to draft at once, in the publish and unpublish confirmations, and for the WordPress import's password-protected entries.

- [#4806](https://github.com/emdash-cms/emdash/pull/4806) [`b58be50`](https://github.com/emdash-cms/emdash/commit/b58be5079daf5dc5320064abd1f676aed25869e6) Thanks [@CacheMeOwside](https://github.com/CacheMeOwside)! - Translates Hindi admin, including the forms plugin settings, block field controls, and form validation messages. Hindi now uses transliterated terms for "content", "content type" and "redirect" across the admin.

- [#4912](https://github.com/emdash-cms/emdash/pull/4912) [`814bba4`](https://github.com/emdash-cms/emdash/commit/814bba4c81ec2f5a42eadb06e4dcc0018009a602) Thanks [@Zahid09987](https://github.com/Zahid09987)! - Updates Indonesian (`id`) admin translations for email settings, form notifications and conditional fields, co-editing and entry lock notices, block and Portable Text editors, redirects, and layout controls.

- [#4987](https://github.com/emdash-cms/emdash/pull/4987) [`90df67a`](https://github.com/emdash-cms/emdash/commit/90df67a74f49ce45151123883d0750fda0db8797) Thanks [@tamersaadeh](https://github.com/tamersaadeh)! - Adds missing Italian translations for the breadcrumb, copy controls, form help, and editor settings toggle.

- [#4785](https://github.com/emdash-cms/emdash/pull/4785) [`d3c66d2`](https://github.com/emdash-cms/emdash/commit/d3c66d28fb65e308b1f7a655dd04e59cbe859fe6) Thanks [@tamersaadeh](https://github.com/tamersaadeh)! - Adds Italian (Italiano) translations for the whole admin interface and makes Italian selectable in the language picker on the sign-in page and in Settings. Browsers that prefer Italian now get the Italian admin automatically, and a site whose language is set to Italian sends its invite, sign-in and recovery emails in Italian. To keep Italian out of the admin, leave `it` out of the `admin.locales` option.

- [#4769](https://github.com/emdash-cms/emdash/pull/4769) [`7ce0d77`](https://github.com/emdash-cms/emdash/commit/7ce0d770c0ace5cfb245a75361848050e4978e55) Thanks [@Yusaku01](https://github.com/Yusaku01)! - Adds missing Japanese translations for block editing, email settings, site status, sidebar customization, content list dates, scheduled publishing notices, and other admin controls.

- [#5028](https://github.com/emdash-cms/emdash/pull/5028) [`817779d`](https://github.com/emdash-cms/emdash/commit/817779ddd1f51061f7500ce32c388ef08a514240) Thanks [@Yusaku01](https://github.com/Yusaku01)! - Updates Japanese translations for publishing and draft confirmation dialogs, editor messages, and breadcrumb controls.

- [#4847](https://github.com/emdash-cms/emdash/pull/4847) [`9b131c3`](https://github.com/emdash-cms/emdash/commit/9b131c37d49e97894937f471b5c8b2ea403576ae) Thanks [@Yusaku01](https://github.com/Yusaku01)! - Adds missing Japanese translations for co-editing, save and recovery notices, revision history, WordPress import warnings, and other admin controls.

- [#4945](https://github.com/emdash-cms/emdash/pull/4945) [`f0c28ef`](https://github.com/emdash-cms/emdash/commit/f0c28ef5e6c7f18662f279ff92f2657f6a9c2613) Thanks [@Yusaku01](https://github.com/Yusaku01)! - Adds Japanese translations for the button that shows and hides the editor's settings panel.

- [#4940](https://github.com/emdash-cms/emdash/pull/4940) [`a570e5d`](https://github.com/emdash-cms/emdash/commit/a570e5d8b6bcac947483ba01ffa61fbb8c34ebc5) Thanks [@khoinguyenpham04](https://github.com/khoinguyenpham04)! - Updates `@cloudflare/kumo` to 2.19.0. These packages now require exactly `@cloudflare/kumo@2.19.0`, so sites and plugins that install Kumo themselves should upgrade to that version to match the admin's prebuilt styles. Update `emdash` and the Forms, Field Kit, AI Moderation and AI Search plugins together, since their earlier releases require Kumo 2.15.0.
  
  In the admin, date pickers use Kumo's refreshed day and month buttons, and button labels are vertically centred.
  
  Plugin admin pages built with Kumo may need changes for `Radio.Group` tests, `DatePicker` style overrides and `Dialog` maximum heights. [Upgrade to Kumo 2.19](https://docs.emdashcms.com/plugins/creating-native-plugins/distributing/#upgrade-to-kumo-219) describes each change, and [Match the admin's Kumo version](https://docs.emdashcms.com/plugins/creating-native-plugins/distributing/#match-the-admins-kumo-version) explains how a plugin pins Kumo.

- [#4968](https://github.com/emdash-cms/emdash/pull/4968) [`e573224`](https://github.com/emdash-cms/emdash/commit/e573224a531d5ec23c37467abf2ec6652e84cdf0) Thanks [@emdash-autofix](https://github.com/apps/emdash-autofix)! - Fixes media usage tracking missing files linked by their `/_emdash/api/media/file/` URL. **Used in** now includes Portable Text paragraph link marks, HTML block `href` and `src` attributes, and whole string or URL field values, including fields inside blocks and repeaters.
  
  Counts both root-relative URLs and full same-site URLs copied from the Media Library. Full URLs must match the site origin resolved from configuration or environment, the Site URL setting, or the setup URL when neither is set. The Site URL setting is used only for HTTPS or loopback HTTP addresses; for other HTTP sites, configure `siteUrl` instead (or `EMDASH_SITE_URL` on Node.js). External URLs and URLs embedded in plain text are not counted. Deleting media still requires reviewing its references first; usage tracking does not prevent deletion.
  
  Playground sessions now record their setup origin automatically, so full URLs from **Copy URL** are counted without setting Site URL manually.
  
  #### Upgrade action
  
  Existing entries are not re-indexed automatically. After upgrading, run `npx emdash media repair-usage --all` against the upgraded instance (use `--url` to select the site), or save the affected entries again. Alternatives are the `media_usage_repair` MCP tool or `POST /_emdash/api/admin/media-usage/repair`, both with `{ "scope": "all" }`. Until repair completes or the entries are saved again, coverage can still show as complete and a linked file can show **No tracked references found**. See the [upgrade instructions](https://docs.emdashcms.com/deployment/updating/#fixed-media-url-link-usage) for connection options and verification.

- [#4919](https://github.com/emdash-cms/emdash/pull/4919) [`a0fdb0d`](https://github.com/emdash-cms/emdash/commit/a0fdb0dffad5179a85f8d7d9848586f4579fea88) Thanks [@MartynasKi](https://github.com/MartynasKi)! - Adds a Lithuanian (`lt`) admin translation covering the whole admin catalog, including system emails and the date picker.

- [#4832](https://github.com/emdash-cms/emdash/pull/4832) [`64b3288`](https://github.com/emdash-cms/emdash/commit/64b32880af1c0ea8d3554b06eca69420a8c56a82) Thanks [@emdash-autofix](https://github.com/apps/emdash-autofix)! - Fixes stale dashboard counts, content lists, calendar entries, trash, and content search results after saving, publishing, unpublishing, deleting, or restoring content in the admin.

- [#4890](https://github.com/emdash-cms/emdash/pull/4890) [`09a0a95`](https://github.com/emdash-cms/emdash/commit/09a0a9531af5bbf0b9c4e0af0a4ecf688d85431c) Thanks [@emdash-autofix](https://github.com/apps/emdash-autofix)! - Fixes built-in search endpoints on PostgreSQL, including Hyperdrive, so they report `503 SEARCH_UNAVAILABLE` instead of returning generic errors or misleading empty results. PostgreSQL search is still unavailable; use a SQLite-family database with FTS5 for built-in full-text search. The editor's link picker explains that content search is unavailable and suggests pasting a URL, without retrying the unsupported search or blaming the network connection.

- [#4893](https://github.com/emdash-cms/emdash/pull/4893) [`af72255`](https://github.com/emdash-cms/emdash/commit/af7225569e7129ef49d1f10380409e1690e29a97) Thanks [@khoinguyenpham04](https://github.com/khoinguyenpham04)! - Fixes the switches on Settings → Sidebars being hard to tell on from off in dark mode. They now use the same blue switch as the rest of the admin.

- [#4942](https://github.com/emdash-cms/emdash/pull/4942) [`1118efe`](https://github.com/emdash-cms/emdash/commit/1118efeb7c0535cda4e8d5e66c1b4f238be682ff) Thanks [@kegren](https://github.com/kegren)! - Translates the Swedish admin strings added in 1.5, including co-editing, the sidebar layout settings and the content list date column.

- [#4980](https://github.com/emdash-cms/emdash/pull/4980) [`88b7795`](https://github.com/emdash-cms/emdash/commit/88b77956074504c734e7ebc14744f87091b0368a) Thanks [@khoinguyenpham04](https://github.com/khoinguyenpham04)! - Fixes taxonomy icons in the admin sidebar and on the Sidebars settings page. Flat taxonomies now show the tag icon and hierarchical ones the folders icon, so a custom flat taxonomy such as Topics no longer looks like Categories. The default Categories and Tags taxonomies look the same as before.

- [#4905](https://github.com/emdash-cms/emdash/pull/4905) [`a5bd731`](https://github.com/emdash-cms/emdash/commit/a5bd7316030a30a553881fbd53367bb5cc05513b) Thanks [@emdash-autofix](https://github.com/apps/emdash-autofix)! - Fixes visual editing deep links to fields inside blocks so the editor opens the addressed block, indexed repeater item, and Advanced section when needed, then scrolls to and focuses the field.
  
  Fixes settings-panel deep links for publication date, bylines, slug, and SEO. The editor opens a collapsed desktop panel or mobile sheet before focusing, preserves the stored panel preference, and keeps collection fields with matching names ahead of these settings aliases.

- [#4440](https://github.com/emdash-cms/emdash/pull/4440) [`c55e559`](https://github.com/emdash-cms/emdash/commit/c55e5595dc15f677ffa1d37620dc33092646aa02) Thanks [@khoinguyenpham04](https://github.com/khoinguyenpham04)! - Fixes `media_picker` subfields in native plugin Portable Text repeaters, so Block Kit types and validation accept the fields that the editor already renders. Each row still stores the selected asset's URL string.
  
  Updates `media_picker` in plugin Portable Text block forms and plugin field widgets to show the selected image in a compact card with visible Replace and Remove buttons. The card labels uploaded media, and image-service URLs that end in a variant rather than a filename, as "Selected image" instead of showing a generated storage key or variant name. The picker URL-encodes local storage keys so keys with spaces or reserved URL characters resolve.

- [#4929](https://github.com/emdash-cms/emdash/pull/4929) [`0e68d47`](https://github.com/emdash-cms/emdash/commit/0e68d47dd028397b3d29379558e94aa547c3a520) Thanks [@emdash-autofix](https://github.com/apps/emdash-autofix)! - Fixes image sub-fields in repeaters ignoring `validation.allowedMimeTypes` in the media picker and during upload, including repeaters inside block types. Configure the image sub-field through a seed, the schema API, or code to opt into formats such as SVG without changing the global upload allowlist. Editing a repeater in Content Types preserves its configured sub-field allowlists.

- [#4835](https://github.com/emdash-cms/emdash/pull/4835) [`41149d9`](https://github.com/emdash-cms/emdash/commit/41149d97e5142176eff83bf9521e5f092a234924) Thanks [@zaochih](https://github.com/zaochih)! - Fixes the "(optional)" marker and the info-icon label on form fields staying in English when the admin is set to another language.

- [#4788](https://github.com/emdash-cms/emdash/pull/4788) [`4cf36d3`](https://github.com/emdash-cms/emdash/commit/4cf36d3d9673ad180f7b7eb5f8908a65b62630c7) Thanks [@nqt9002](https://github.com/nqt9002)! - Adds a Vietnamese (`vi`) admin translation covering the whole admin catalog, including system emails and the date picker.

- [#4834](https://github.com/emdash-cms/emdash/pull/4834) [`7218164`](https://github.com/emdash-cms/emdash/commit/72181643a1e16dbf6e0af293d869bc8bd7fbac9c) Thanks [@zaochih](https://github.com/zaochih)! - Adds missing Simplified Chinese translations for email settings, co-editing and sync status notices, block editing, redirects, sidebar customization, site status, and other admin controls, and makes the terms for slug, taxonomy term, and reusable section consistent across the catalog.

- [#4845](https://github.com/emdash-cms/emdash/pull/4845) [`c73c600`](https://github.com/emdash-cms/emdash/commit/c73c6008f49c66d4f6629bf7436c883877e21344) Thanks [@leevincent](https://github.com/leevincent)! - Updates the Traditional Chinese (Taiwan, `zh-TW`) admin translations for form notifications, content revision history, publishing controls, and media management.
- Updated dependencies [[`a570e5d`](https://github.com/emdash-cms/emdash/commit/a570e5d8b6bcac947483ba01ffa61fbb8c34ebc5), [`c55e559`](https://github.com/emdash-cms/emdash/commit/c55e5595dc15f677ffa1d37620dc33092646aa02)]:
  - @emdash-cms/blocks@1.6.0
  - @emdash-cms/registry-client@0.7.3
  - @emdash-cms/registry-lexicons@0.7.1
