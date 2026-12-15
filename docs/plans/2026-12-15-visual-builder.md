# Visual builder implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let a non-technical administrator design a page, header, and footer with Elementor-style controls, and have that chrome wrap every public page.

**Architecture:** A new `packages/visual-builder` package owns the layout document, validation, style-to-CSS mapping, and HTML render. `packages/core` stores header, footer, and page layouts and enforces roles. `packages/admin` hosts the canvas and must call the same style mapper the public renderer uses. The `emdash()` integration registers the builder route and wraps existing Astro pages in the published chrome.

**Tech Stack:** TypeScript, Vitest, Astro server output, React admin, SQLite and D1 (existing EmDash databases). Fork from current `emdash-cms/emdash` main (package `emdash` 1.8.0 as of this plan), not from the site's `^1.3.0` dependency.

**Spec:** `docs/specs/2026-12-15-visual-builder-design.md` in the fondation-emDash repo. Copy that file into the fork at the same path before Task 1. Do not implement in fondation-emDash.

## Global Constraints

- Do not run PHP, WordPress, or Elementor.
- No contact forms, Yoast panel, popups, motion, WooCommerce widgets, raw CSS box, or Elementor JSON import.
- Do not enable Astro `prefixDefaultLocale` or `prefix-always`.
- Image values are media objects (`id`, `src`, `alt`), not URL strings.
- Style values are structured data. Unknown keys are dropped and never echoed.
- Button URLs are only `http`, `https`, `mailto`, `tel`, or a root-relative path. Anything else is rejected on save.
- A layout document over 256KB is rejected on save.
- Device widths: desktop is the base, tablet is under 1024px, mobile is under 640px.
- One header and one footer per locale. They wrap every public page, including Astro routes. An empty published header renders no header.
- Contributor may draft a page they can edit, and cannot edit header or footer or publish. Author may publish their own pages, and cannot edit header or footer. Editor and Admin may edit and publish all three. The server checks the action.
- Admin preview and the public renderer call `styleToCss`.
- Posts stay Portable Text. Only a collection flagged `visualBuilder: true` stores a layout document.

## Execution rulings

These correct the plan against `emdash` 1.8.0 at `035fa709`. The spec still wins on behavior.

- `pnpm-workspace.yaml` already includes `packages/*`. Do not edit it.
- New package tests live in `packages/visual-builder/tests/`, not `src/`. Core tests live in `packages/core/tests/`. Admin tests live in `packages/admin/tests/`.
- Model `packages/visual-builder` on `packages/internal-utils`: `exports`, `tsdown.config.ts`, `vitest`, and a `build` script. Package name `@emdash-cms/visual-builder`.
- Migrations are `packages/core/src/database/migrations/103_visual_builder.ts`, registered in `packages/core/src/database/migrations/runner.ts`. Not `src/db/`.
- `emdash()` is `packages/core/src/astro/integration/index.ts`. Public chrome is response middleware under `packages/core/src/astro/middleware/`, not an Astro layout wrapping site pages. Skip `/_emdash`, non-HTML, and prerendered responses.
- Header and footer get their own per-locale draft, live, and revision rows. Page layouts are a JSON field on entries in a collection flagged `visualBuilder`, saved through the existing content draft and publish path.
- Permissions are added in `packages/auth/src/rbac.ts` with a `rbac.decisions.json` entry. Header and footer edits require an Editor-level permission. Do not invent permission strings in route files.
- Shipped templates that hardcode `<header>` and `<footer>` must stop rendering that chrome, or the wrapper doubles it. That template edit is part of Task 5.
- A failed cache purge fails the publish. Use the invalidation helper that propagates errors.
- `renderLayout` takes a media resolver argument. It does not import core.
- Do not open a pull request or push. Local branch only.

## Review Focus

- A button URL of `javascript:alert(1)` is rejected on save and never rendered.
- An unknown style key such as `css` is dropped and does not appear in public HTML.
- A saved draft header is invisible on the public site; only the published header is.
- A Contributor session that posts a header publish is rejected by the server.
- Mobile with no column shares stacks columns in document order; it does not keep the desktop 12-share row.

---

### Task 1: Layout document

**Review:** per-task — persisted format

**Files:**
- Create: `packages/visual-builder/package.json`
- Create: `packages/visual-builder/src/document.ts`
- Create: `packages/visual-builder/tests/document.test.ts`
- Create: `packages/visual-builder/tsdown.config.ts`
- Create: `packages/visual-builder/vitest.config.ts`

**Interfaces:**
- Consumes: nothing
- Produces: `parseLayout(input: unknown): LayoutDocument` throws `LayoutRejected` with `code` `UNKNOWN_KEY`, `BAD_URL`, `TOO_LARGE`, `BAD_TREE`, or `BAD_SHARE`. `LayoutDocument` is `{ sections: Section[] }`. `Section` has `columns` and `style`. `Column` has `share` (integers summing to 12) and `blocks`. Block `type` is `heading` | `text` | `image` | `button` | `spacer`.

- [ ] **Step 1: Write the failing test**

Assert `parseLayout` accepts a section with one column (`share: 12`) and a heading, and rejects: a `javascript:` button URL (`BAD_URL`), a style key `css` (`UNKNOWN_KEY`), shares that sum to 11 (`BAD_SHARE`), a nested column (`BAD_TREE`), and a payload whose JSON is over 256KB (`TOO_LARGE`).

- [ ] **Step 2: Run the test**

Run: `pnpm --filter @emdash-cms/visual-builder exec vitest run tests/document.test.ts`
Expected: FAIL, `parseLayout` is not defined.

- [ ] **Step 3: Implement `parseLayout` in `packages/visual-builder/src/document.ts`**

Accept only the keys in the spec. Do not store rejected documents.

- [ ] **Step 4: Re-run the test**

Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add packages/visual-builder pnpm-workspace.yaml
git commit -m "feat: validate visual builder layout documents"
```

### Task 2: Style mapping

**Files:**
- Create: `packages/visual-builder/src/style.ts`
- Create: `packages/visual-builder/tests/style.test.ts`

**Interfaces:**
- Consumes: style partials from `LayoutDocument` (`base`, optional `tablet`, optional `mobile`)
- Produces: `styleToCss(style: StyleObject): string` returning a class or a validated declaration block. `resolveDevice(style, device: "desktop" | "tablet" | "mobile"): StylePartial` where unset keys fall through to the wider device, then to `base`.

- [ ] **Step 1: Write the failing test**

A tablet partial that sets only color keeps the desktop font size. A mobile partial with no column shares does not emit a 12-column row. `styleToCss` output for `{ css: "x" }` after parse does not contain `x`. Mapped keys are margin, padding, font, size, weight, line height, color, background, border width, radius, and the layout keys (content width `full` or `boxed`, gap, alignment, min height, visibility).

- [ ] **Step 2: Run the test**

Run: `pnpm --filter @emdash-cms/visual-builder exec vitest run tests/style.test.ts`

Expected: FAIL

- [ ] **Step 3: Implement `styleToCss` and `resolveDevice`**

- [ ] **Step 4: Re-run the test**

Expected: PASS

- [ ] **Step 5: Commit** `feat: map visual builder styles to CSS`

### Task 3: Public HTML

**Files:**
- Create: `packages/visual-builder/src/render.ts`
- Create: `packages/visual-builder/tests/render.test.ts`

**Interfaces:**
- Consumes: `parseLayout`, `styleToCss`
- Produces: `renderLayout(doc: LayoutDocument, chrome: "header" | "main" | "footer"): string`

- [ ] **Step 1: Write the failing test**

`renderLayout` emits `header`, `main`, or `footer` matching the argument. A heading block emits `h1` through `h4` only. An image emits the media `src` and stored alt. A button emits an anchor. An empty document emits the chrome element with no child. The string `javascript:` does not appear.

- [ ] **Step 2: Run the test**

Run: `pnpm --filter @emdash-cms/visual-builder exec vitest run tests/render.test.ts`

Expected: FAIL

- [ ] **Step 3: Implement `renderLayout`**

Escape text. Do not concatenate administrator strings into `style` attributes; use `styleToCss`.

- [ ] **Step 4: Re-run the test**

Expected: PASS

- [ ] **Step 5: Commit** `feat: render visual builder layouts to HTML`

### Task 4: Save, publish, and roles

**Review:** per-task — authentication

**Files:**
- Create: `packages/core/src/visual-builder/store.ts`
- Create: `packages/core/tests/visual-builder/store.test.ts`
- Create: `packages/core/src/database/migrations/103_visual_builder.ts`
- Modify: `packages/core/src/database/migrations/runner.ts`
- Modify: `packages/auth/src/rbac.ts` and its decisions JSON

**Interfaces:**
- Consumes: `parseLayout`
- Produces: `saveDraft(actor, target, locale, input)`, `publish(actor, target, locale)`, `readPublished(target, locale)`, `restoreRevision(actor, target, locale, revisionId)`. `target` is `{ kind: "header" | "footer" }` or `{ kind: "page", collection: string, id: string }`.

- [ ] **Step 1: Write the failing test**

A Contributor `publish` of a header throws a permission error and does not change `readPublished`. An Author `saveDraft` of a header throws. An Editor `saveDraft` then `publish` makes `readPublished` return the new document, and the previous published document remains restorable. A draft save does not change `readPublished`. `javascript:` input never reaches the database.

- [ ] **Step 2: Run `pnpm --filter emdash exec vitest run src/visual-builder/store.test.ts`**

Expected: FAIL

- [ ] **Step 3: Implement the store and migration**

Header and footer are not page rows. Page layouts belong to collections with `visualBuilder: true`. Keep SQLite and D1 on the same migration path the package already uses.

- [ ] **Step 4: Re-run the test**

Expected: PASS

- [ ] **Step 5: Commit** `feat: store and authorize visual builder documents`

### Task 5: Routes and site-wide chrome

**Files:**
- Create: `packages/core/src/astro/visual-builder-route.ts`
- Create: `packages/core/src/astro/VisualBuilderChrome.astro`
- Create: `packages/core/src/astro/visual-builder-chrome.test.ts`
- Modify: `packages/core/src/astro/index.ts` (the `emdash()` integration)

**Interfaces:**
- Consumes: `readPublished`, `renderLayout`
- Produces: `renderChrome(locale, bodyHtml: string): string` and a registered route for `visualBuilder` collections. `emdash()` wraps public Astro pages with that chrome.

- [ ] **Step 1: Write the failing test**

Given a published header and footer, `renderChrome("fr", "<p>post</p>")` returns the header HTML, then the post body, then the footer HTML. With no published header, the result has no `header` element and still contains the post body. A builder entry with no layout renders an empty `main` inside the chrome. A path that already has an Astro route is not replaced.

- [ ] **Step 2: Run `pnpm --filter emdash exec vitest run src/astro/visual-builder-chrome.test.ts`**

Expected: FAIL

- [ ] **Step 3: Implement the wrapper and register it from `emdash()`**

Preview of a draft is allowed only for a signed-in user who can edit that document. Public requests read published documents only. If a cache hint exists, `publish` invalidates it before returning.

- [ ] **Step 4: Re-run the test**

Expected: PASS

- [ ] **Step 5: Commit** `feat: wrap every public page in builder chrome`

### Task 6: Admin canvas

**Files:**
- Create: `packages/admin/src/visual-builder/Canvas.tsx`
- Create: `packages/admin/src/visual-builder/Canvas.test.tsx`
- Modify: the admin route table (the module that registers `/_emdash/admin` pages in `packages/admin`)

**Interfaces:**
- Consumes: `parseLayout`, `styleToCss`, `saveDraft`, `publish` over the existing admin API
- Produces: screens Header, Page, and Footer, with device switch `desktop | tablet | mobile`, and actions Preview, Save draft, Publish.

- [ ] **Step 1: Write the failing test**

Selecting a section shows layout, spacing, typography, background, and border. Save draft calls the draft endpoint and does not call publish. The preview markup equals `renderLayout` for the same document.

- [ ] **Step 2: Run `pnpm --filter @emdash-cms/admin exec vitest run src/visual-builder/Canvas.test.tsx`**

Expected: FAIL

- [ ] **Step 3: Implement the canvas**

Text edits on the canvas. Image choice uses the existing media library. No CSS text field.

- [ ] **Step 4: Re-run the test**

Expected: PASS

- [ ] **Step 5: Commit** `feat: add the visual builder canvas`

## Self-review

Spec coverage: document shape, controls, devices, header/footer site-wide, roles, empty header, draft/publish, revisions restore, font list, 256KB cap, shared style mapper, no Astro edit for a style change, existing routes win. Font-list settings UI is an Admin field on the existing site settings screen, added in Task 6 if that screen already edits settings; otherwise it is a follow-up inside Task 6 before the canvas commit. Contact forms and Yoast are out of this plan on purpose.

Type names used above are the names later tasks must import. No second name for the same function.

Review marks are only on Task 1 (persisted document) and Task 4 (authentication). Task 5's route collision and empty-header cases are in its test, not a separate review class.
