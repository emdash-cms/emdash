# Visual builder for an EmDash fork

## Intent

Non-technical administrators who today build sites in WordPress with Elementor need to design a page, header, and footer themselves. They are not Astro developers. A fixed kit of sections is not enough. They need Elementor-style controls: layout, spacing, typography, color, background, border, and a separate override for desktop, tablet, and mobile.

This project is the first of three. Contact forms, then a Yoast-style SEO panel, are later projects and are not designed here.

## Why

EmDash already gives editors collections, roles, media, drafts, revisions, menus, widgets, and rich text. Its own documentation says Astro still owns the HTML, and the admin is not a visual page builder. That is the gap these administrators hit. Without a canvas they can style, the fork is not a replacement for the WordPress platform they already know.

## Goals

- An administrator opens Header, Footer, or a page and edits it on a canvas, seeing the same structure visitors will see.
- Each section and each block exposes Elementor-style controls: layout, spacing (margin and padding, per side), typography (font, size, weight, line height, color), background (color or image), border (width, radius, color), and a device switch (desktop, tablet, mobile). A device override replaces only the values set on that device. Unset values fall through to the wider device, then to the base values.
- The first blocks are heading, text, image, button, and spacer. Sections contain columns. Columns contain blocks. Columns are structure, not a block.
- Header and footer are site-wide documents, not fields on one page. The published header and footer wrap every public page, including Astro-rendered routes such as the blog, a post, and search. Those routes keep their own body. A page built on the canvas is body only.
- Publish makes the stored layout what visitors see. No Astro edit and no deploy are required for a layout or style change.
- The layout is draftable, revisable, and publishable with the same save/publish split EmDash already uses for content. Header and footer have their own draft and published versions.
- An Editor or Admin can edit the header, footer, and pages. A Contributor cannot publish. The server enforces this. Hiding the canvas is not the boundary.
- Existing Astro-rendered routes keep working. A page that has no builder document still renders through its current Astro template.

## Non-goals

- Running WordPress, PHP, Elementor, Yoast, or any WordPress plugin zip.
- Contact forms, form storage, and mail delivery. A later project adds a form block.
- Yoast-style SEO analysis, sitemaps, and social previews. EmDash already stores an SEO title and description. That panel is a later project.
- Popups, motion effects, WooCommerce widgets, loop builders, and a raw CSS box.
- Designing the blog index, post body, category archives, or search results on the canvas. Those stay Astro templates in this project.
- Importing an existing Elementor JSON export.
- A new theme marketplace.

## Anti-goals

- A builder that saves a layout the public site does not render until a developer changes Astro.
- A control that only works in the admin preview.
- Silent fallback to a hardcoded header when the published header is empty. An empty published header renders no header. The editor shows that emptiness before publish.
- Executing administrator-authored CSS or HTML. Values are structured controls, rendered by the platform.

## Constraints

- Implementation target is a fork of [emdash-cms/emdash](https://github.com/emdash-cms/emdash), not the `fondation-emDash` site repo. This file is the spec until that fork exists. Do not implement this inside `fondation-emDash`.
- EmDash 1.3 does not run PHP and is not a visual page builder. Documented extension points that do not satisfy this project: a `template` select mapped to Astro layouts, widget areas placed by a template, and a blocks field whose look is fixed in Astro components. Those stay for sites that want them. The builder is a new platform surface.
- Public pages stay server-rendered. No `getStaticPaths()` for builder content.
- Image values are media objects (`id`, `src`, `alt`), not URL strings. The image block stores a media reference plus alt text.
- Do not enable Astro `prefixDefaultLocale` or `prefix-always`. That routing 404s `/_emdash/admin`.
- Header, footer, and each page layout are per locale when i18n is enabled, matching EmDash's row-per-locale model. A missing translation does not invent a translated header. The public renderer uses the locale being rendered, then the configured fallback chain, then renders no chrome if none exist.
- Style values are data, not CSS strings from the administrator. The renderer maps the data to a bounded set of CSS properties. Unknown keys are ignored and not echoed into the page.

## Approaches

1. **Run Elementor inside the fork.** Existing WordPress plugins keep working. Rejected. It keeps administrators in WordPress and commits the fork to PHP. They asked for those jobs inside EmDash, not for the zip files to load.
2. **Fixed section kit.** Administrators stack designed sections and fill fields. Rejected. They said a fixed kit is not enough. They need the controls.
3. **Body-only canvas.** Controls apply to the page, and Astro keeps the header and footer. Rejected. They need to design the header and footer the way Elementor's theme builder does.
4. **Chosen: canvas for header, footer, and page, with structured Elementor-style controls.** The platform stores the layout and renders it. Astro templates remain for routes that are not builder pages.

## What they decided

- Fork EmDash and add the missing platform behavior. Do not patch the foundation site.
- Do not run WordPress plugins.
- Elementor-style controls, not a fixed kit.
- Header and footer are in this project, not a follow-up. They wrap the whole site, including pages that are not built on the canvas.
- The people using it are not developers. Success is that they can publish a visual page, header, and footer without a developer.

## Calls made here

- First blocks are heading, text, image, button, and spacer. Columns are the structure that holds them. Reason: that set can build a header, a footer, and a simple landing page. More widgets wait for a later project.
- No raw CSS box in this project. Reason: unstructured CSS is how a non-technical editor breaks every page, and it fights the rule that only structured controls are stored. They asked for Elementor's controls, which this set covers, not for a stylesheet.
- One header document and one footer document per locale, not a library of header templates. Reason: Elementor's display conditions (a different header per page type) are a second product. This project uses the same header and footer on every builder page.
- Builder pages are a collection flag, not a parallel CMS. A collection marked `visualBuilder: true` stores a layout document instead of requiring a Portable Text body. Posts stay Portable Text unless a later project says otherwise.
- Device widths are fixed: desktop is the base, tablet is under 1024px, mobile is under 640px. Reason: configurable breakpoints are not needed to ship the controls.
- The canvas is a platform admin screen at `/_emdash/admin`, not a plugin installed per site. Reason: they asked for the platform, and a site plugin would not reach other sites on the fork.

## Settled after builder check

These were open in the first draft. They are calls, not decisions the administrators made.

- The fork's EmDash integration owns the public route for collections flagged `visualBuilder`. A site does not add an Astro file to adopt the builder. An existing Astro route wins if the slug collides (`/search`, `/posts`, and any file the site already has). A builder entry with no layout yet renders an empty `main` inside the published chrome.
- They decided the published header and footer wrap every public page. Astro routes keep their body and render inside that chrome. The integration supplies the chrome wrapper. A theme does not copy header markup into each layout. An empty published header renders no header, on builder pages and on Astro pages alike.
- `columns` is structure, not a nestable block. The tree is section, then columns, then blocks. No column inside a column.
- The layout control keys are: content width (`full` or `boxed`), gap, horizontal alignment, vertical alignment, min height, and visibility (`visible` or `hidden`). Column width shares may be set per device. If a device does not set shares, tablet keeps the desktop shares and mobile stacks the columns in order.
- Roles follow EmDash content rules. A Contributor may save a draft of a page they can edit, and cannot edit the header or footer or publish anything. An Author may publish their own pages, and cannot edit the header or footer. An Editor or Admin may edit and publish pages, the header, and the footer. The server checks the action.
- Header and footer revisions store history and support restore. A visual diff is not required in this project.
- Typography offers an enumerated font list. An Admin edits that list in site settings. The platform default is the site's already loaded fonts plus generic sans-serif and serif. The builder does not accept a typed font name and does not add a new font host.
- The fork keeps EmDash's current databases, including SQLite and D1. A layout document over 256KB is rejected on save. If the public route is cached, publish invalidates that cache before the action returns, so the next request sees the published layout.
- Admin preview and the public renderer call the same style-to-CSS mapping. A control that appears in preview and not on the public page is a bug.

## What the administrator sees

```
Header | Page | Footer          desktop | tablet | mobile
+----------------------------------+  +------------------+
| [Logo image]  [Button]           |  | Section          |
|                                  |  |  layout          |
| [ Heading                    ]   |  |  spacing         |
| [ Text                       ]   |  |  typography      |
|                                  |  |  background      |
+----------------------------------+  |  border          |
Preview | Save draft | Publish       +------------------+
```

Selecting a section or a block opens its controls. Editing text happens on the canvas. Choosing an image opens the existing media library. Save draft does not change the live site. Publish does.

## Stored layout

A layout document is a tree:

- `sections[]`, ordered
- each section has `columns[]` and a style object
- each column has a width share (the shares in a section sum to 12) and `blocks[]`
- each block has `type` (`heading`, `text`, `image`, `button`, `spacer`) and a style object
- a style object has `base` plus optional `tablet` and `mobile` partials
- each partial may set only the known control keys listed under Goals

Heading stores text and a level (h1–h4). Text stores plain text in this project, not Portable Text. Button stores label, URL, and whether the link opens in a new tab. Image stores a media reference and alt text. Spacer stores no content, only style. Link URLs are `http`, `https`, `mailto`, `tel`, or a root-relative path. Anything else is rejected on save.

Header and footer documents use the same tree. They are not entries in the pages collection.

## Public render

A builder page route renders the published header, then the published page layout, then the published footer, for the request locale. Unpublished drafts are not visible on the public site. Preview uses the draft and is available only to a signed-in user who can edit that document.

The renderer emits semantic elements (`header`, `main`, `footer`, headings, paragraphs, anchors, images) and applies only the mapped CSS properties. It does not inject administrator strings into `style` attributes beyond the numeric and enumerated values it itself validated.

## What is left to the builder

- The exact database tables, JSON column, and migration, provided the document shape above is what editors save and what the public site reads.
- How the canvas is implemented inside the existing admin shell, provided it lives at `/_emdash/admin` and uses the existing media library and draft/publish actions.
- The CSS property mapping for each control, provided unknown keys are dropped and administrator CSS strings are never stored.
- Test layout and fixtures. The observable results above are the contract.
- Whether the fork is a GitHub fork or a local clone. Do not implement in `fondation-emDash`.

## Out of this write-up

Contact forms and the Yoast-style panel are named so a builder does not sneak them in. They get their own design after this project is approved and built.
