---
title: Use Astro's image.breakpoints in EmDash's image components
type: feature-plan
status: proposed
authors:
  - Yiğit Özen (@yigitozen33)
discussion: null
initiative: null
created: 2026-12-17
---

# Use Astro's `image.breakpoints` in EmDash's image components

## Problem and user case

We run the ikas.com marketing site on EmDash 1.8 with Cloudflare image transformations. Many of our images sit in slots narrower than 640 CSS pixels: logos, cards, a 300 px banner, a 280 px square on phones. We give these images an accurate `sizes`. Even so, the smallest candidate in their srcset is 640w, so the browser downloads 640w even for a 280 px slot at 1x.

The cause is that `responsiveWidths()` in `packages/core/src/media/responsive.ts` always builds widths from the fixed `RESPONSIVE_BREAKPOINTS` list (640, 750, 828, 960, 1080, 1280, 1600, 1920). `Image.astro`, `Gallery.astro` and `EmDashImage.astro` all call it. Astro already has a setting for this list, `image.breakpoints`, but EmDash ignores it. A site cannot add smaller widths without patching EmDash.

We measured the browser's chosen candidate against the pixels each image fills, across 134 of our pages. After giving our components accurate `sizes`, about a third of the remaining over-download at a 1440 px viewport comes from slots narrower than 640 px receiving the 640w candidate.

## Proposed behavior

When the site sets `image.breakpoints` in its Astro config, EmDash's image components build srcset widths from that list instead of `RESPONSIVE_BREAKPOINTS`. When the site does not set it, output is unchanged.

Everything else in `responsiveWidths()` stays as it is: the 2x cap, the original-width cap and the exact rendered width as a candidate.

Worked example. A site sets:

```js
// astro.config.mjs
export default defineConfig({
  image: { breakpoints: [320, 480, 640, 750, 828, 960, 1080, 1280, 1600, 1920] },
});
```

An image whose file is 1096 px wide, rendered with `sizes="280px"`:

- Today: `srcset` widths 640, 750, 828, 960, 1080, 1096. At 1x the browser downloads 640w.
- With this change: widths 320, 480, 640, 750, 828, 960, 1080, 1096. At 1x the browser downloads 320w, a quarter of the pixels.

## Goals

- A site can choose the srcset widths EmDash's image components generate, using Astro's existing `image.breakpoints` setting.
- Sites that do not set `image.breakpoints` get exactly the same HTML as today.

## Non-goals

- Changing EmDash's default breakpoint list.
- A new EmDash-specific configuration option.
- Per-image overrides of the width list.
- Changing how `sizes` is computed.

## Interfaces and compatibility

- `responsiveWidths(maxWidth, originalWidth?, breakpoints?)` gains an optional third parameter. It defaults to `RESPONSIVE_BREAKPOINTS`, so existing callers are unaffected.
- `Image.astro`, `Gallery.astro` and `EmDashImage.astro` pass `imageConfig.breakpoints` from `astro:assets`.
- No new configuration, no stored data, no admin UI change.
- A site that already sets `image.breakpoints` for Astro's own responsive images will see EmDash images follow the same list. We think this is what such a site expects, but it is a visible change for those sites; see the open question.

## Errors and edge cases

- An empty or missing list falls back to `RESPONSIVE_BREAKPOINTS`.
- Values that are not finite positive numbers are ignored. Values are rounded, de-duplicated and sorted, so the list's order does not matter.
- The existing caps still apply: no candidate above 2x the rendered width, and none above the original file width when it is known.

## Verification

- Unit tests for `responsiveWidths()`: unchanged output without a list; a custom list with small widths; an empty list; an unsorted list with duplicates and invalid values; caps still applied.
- Component tests (or rendered-output tests) showing that `Image`, `Gallery` and `EmDashImage` use `image.breakpoints` when it is set and produce today's srcset when it is not.
- Manual check on a site with and without `image.breakpoints`.

## Open questions

- Should sites that already set `image.breakpoints` get the new behavior automatically, or should EmDash read it only behind an explicit opt-in? We propose following it automatically, because the setting already means "the widths this site wants".
