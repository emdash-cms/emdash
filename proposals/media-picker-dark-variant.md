---
title: Dark mode variant for Block Kit media pickers
type: feature-plan
status: proposed
authors:
  - vance (@mvvmm)
discussion: https://github.com/emdash-cms/emdash/discussions/1877
created: 2026-11-16
---

# Dark mode variant for Block Kit media pickers

## Problem and user case

- Image fields support a dark variant (`options: { darkVariant: true }`). Images in plugin Portable Text blocks do not.
- Plugin block forms accept Block Kit elements only, so there is no native `image` field and no dark slot.
- Plugin authors with logo-heavy blocks cannot offer editable dark logos.
- Discussion #1877, point 2.

## Proposed behavior

New optional `dark_action_id: string` on `media_picker`. Setting it enables the dark mode variant slot and chooses the sibling key used to store the variant URL. Builder: `mediaPicker("logo", "Logo", { darkActionId: "logo_dark" })`.

```ts
{ type: "media_picker", action_id: "logo", label: "Logo", dark_action_id: "logo_dark" }
```

Stored value, beside the primary under the chosen key (so existing plugins can keep an existing key such as `logoDark` without migrating stored data):

```json
{ "logo": "/_emdash/api/media/file/a.png", "logo_dark": "/_emdash/api/media/file/a-dark.png" }
```

Editor:

- Once a primary is picked, "Add dark mode variant" appears below it.
- The variant card has Replace and Remove.
- Same `mime_type_filter` as the primary.
- Removing the primary removes the variant. Replacing it keeps the variant.
- Works as a top-level block field and as a repeater sub-field.

Site rendering, no core change:

```astro
<Image image={node.logo} darkVariant={node.logo_dark} />
```

## Goals

- Same editor experience as image-field dark variants.
- Existing `media_picker` values keep working unchanged.

## Non-goals

- A dark version on media library items.
- Making the dark slot required.
- Native `blocks` fields (already support `darkVariant`).
- Tracking dark URLs in media usage. Depends on #4240.

## Interfaces and compatibility

- `MediaPickerElement`: new optional `dark_action_id?: string`.
- `@emdash-cms/blocks`: new `mediaPicker` option `darkActionId?: string`.
- Stored data: sibling key named by `dark_action_id`, written only when `dark_action_id` is set.
- Additive. No migration. Primary value stays a URL string.

## Errors and edge cases

- `dark_action_id` must be a non-empty string, otherwise a validation error.
- `dark_action_id` equal to `action_id` is a validation error.
- A variant without a primary is not offered or shown.

## Verification

- Unit: builder output, `dark_action_id` non-empty string check, and self-collision (`dark_action_id === action_id`) rejection.
- Component: no slot without a primary; variant stored under `dark_action_id`; replace keeps it; remove-primary clears both in one update; remove-variant clears only it.
- E2E: a plugin block round-trips and renders `emdash-image--light` and `--dark`.
- Manual: block dialog in LTR and Arabic.

## Open questions

- Feature plan or RFC? This adds a plugin-facing option on `media_picker`.
