---
title: Show forms to visitors in the site's language
type: feature-plan
status: proposed
authors:
  - Arjen de Jong (@arjen-mediasoep)
discussion: null
initiative: null
created: 2026-12-18
---

# Show forms to visitors in the site's language

## Problem and user case

A site that is not in English shows its visitors a form from `@emdash-cms/plugin-forms` partly in English. The labels, help text and options come from the form definition, so the site owner writes those in their own language. The texts the plugin adds itself are English:

- stored defaults: a new form gets the submit label "Submit" and the confirmation message "Thank you for your submission." (`schemas.ts`, `handlers/forms.ts`, `admin.tsx`), so every form already stores English unless the owner notices and changes it;
- in the markup (`FormEmbed.astro`): "Next", "Previous", the page name "Page 1" (an `aria-label`) and the honeypot label "Leave blank" (inside an `aria-hidden` block, so only seen without CSS);
- in the client script: "Submitting...", "Submitted successfully.", "Something went wrong. Please try again.", "Network error. Please try again.", and the progress line "Step 1 of 2";
- field validation: with JavaScript on, the client shows the browser's own `validationMessage`, which follows the browser's language, not the page's;
- the Turnstile widget, which is rendered without a `language` and follows the browser;
- the submit route's errors ("{label} is required", "{label} must be a valid email address", "Spam verification failed. Please try again.", the file type and size errors, "This form is not currently accepting submissions"). Field errors reach the visitor when the server's checks differ from the browser's (phone and URL patterns); the thrown errors never do, because the client replaces them with "Something went wrong".

I run Dutch sites on EmDash. A Dutch visitor sees a "Submit" button until the owner renames it, "Step 1 of 2" above a multi-page form, browser messages in whatever language their browser uses, and "Something went wrong" when the spam check fails. A screen reader announces "Page 1" and "Submitting...". These sites set their one language in Astro's `i18n` config (`defaultLocale: "nl", locales: ["nl"]`), which EmDash already reads as the content language, so `Astro.currentLocale` is `"nl"` on every page; the plugin just never looks at it. The only workaround today is a script that rewrites the plugin's English in the browser after every change it makes, which breaks when the plugin changes a text and does nothing for the stored defaults.

The plugin's admin screens use the admin Lingui catalog (`admin.tsx`); this plan covers what visitors see.

## Proposed behavior

The plugin ships a small catalog per language for its visitor-facing texts, and renders each form in one locale:

1. the `locale` prop of `<Form>` when given;
2. otherwise `Astro.currentLocale`;
3. otherwise English.

This is how `LiveSearch` and the AI Search plugin already pick their locale. A single-language site that is not in English sets that one language in Astro's `i18n` config, as EmDash already expects for its content language; with one locale there is no URL prefix and content i18n stays off (`isI18nEnabled` needs more than one locale). A site without `i18n` keeps the current English.

Before the catalog lookup, the locale is matched against the shipped catalogs by language tag (`nl-BE` → `nl`); a locale without a catalog falls back to English. A catalog missing a text falls back to English for that text only.

```astro
---
import { Form } from "@emdash-cms/plugin-forms/ui";
---
<Form id="contact" />              <!-- i18n locales ["nl"]: "Stap 1 van 2" -->
<Form id="contact" locale="de" />  <!-- German on this page only -->
```

A form embedded in Portable Text has no props, so it always follows steps 2 and 3. `FormEmbed` reads `Astro.currentLocale` itself, so that still gives the page's language.

- **Stored defaults:** a new form gets its submit label and confirmation message in the admin's locale, through the admin catalog, as #5564 already proposes. Existing forms keep what they store; the owner changes them in the form settings.
- **Markup:** `FormEmbed.astro` renders its own texts from the catalog. A form's own submit, next and previous labels still win over the defaults.
- **Client script:** its texts come with the form as a `data-` attribute that `FormEmbed` renders, so the client script loads no catalog and stays the same size. The same attribute carries the messages for an empty required field, a malformed email, URL or phone number, and too short or too long input. The client sets them with `setCustomValidity`, so the visitor no longer sees browser messages in another language.
- **Turnstile:** the widget is rendered with `language` set to the code of the catalog in use (`nl`), not the raw page locale: Turnstile supports `nl` but not `nl-BE`, and falls back to English for codes it does not know. Without a catalog match it stays `auto`, as now.
- **Submit route:** the client sends the form's locale as `_locale` inside `data`, like `_hp`. The route writes its field errors in that language. When the route refuses a submission with a message (spam check, file type or size, form closed), the client shows that message instead of "Something went wrong".

The first catalogs are English (the current texts, unchanged) and Dutch. Other languages are added as translation PRs once this plan is accepted.

## Goals

- Every text the plugin itself shows a visitor comes from a catalog: markup, client script, field validation, the Turnstile widget and the submit route's messages.
- A site whose Astro `i18n` config names a supported language shows new forms without English, with no plugin options set.
- English output stays exactly as it is now on English sites and sites without `i18n`.
- Adding a language means adding one catalog file and one line in the catalog index.

## Non-goals

- The plugin's admin screens. Their remaining strings are wrapped in #5564 and #4878.
- The emails the plugin sends: the notification and digest to the owner, and the autoresponder to the visitor, whose subject and body the owner writes.
- Translating the form definition (labels, options, confirmation message) per locale. The owner writes those in the site's language.
- Following the locale of the content entry a form is embedded in. The `locale` prop covers pages whose language is not in the route.
- Lingui for the site-side runtime. A plain object per locale is enough for about 40 texts and keeps the client bundle unchanged.

## Interfaces and compatibility

- `<Form>` and `FormEmbed` get an optional `locale` prop, defaulting to `Astro.currentLocale` as `LiveSearch.astro` does.
- `_locale` travels in `data`. Validation copies only defined fields into the stored record, and field names must start with a letter, so `_locale` cannot collide with a field and never reaches storage, webhooks or exports.
- Error responses keep their shape (`{ field, message }`); only the language of `message` can differ. Non-browser clients that send no `_locale` get English, as now.
- Existing forms keep their stored submit label and confirmation message. Only the defaults for new forms change.
- The catalogs live in the plugin (`src/locales/<code>.ts`). They are not part of the admin Lingui catalog, which only the admin loads.
- The change is additive and easy to reverse, so a feature plan rather than an RFC.

## Errors and edge cases

- A `_locale` that is not a valid locale code, or has no catalog, is treated as English and never rejected, so an odd value cannot block a submission.
- `Astro.currentLocale` is matched to a catalog the same way as the prop; a locale with no catalog (for example `fr` before a French catalog exists) gives English.
- Pluralised texts ("at least {n} characters") use `Intl.PluralRules` for the locale.
- A page with two forms in different locales works, because each form carries its own texts and `_locale`.
- On a multilingual site with a locale in the URL (`/en/…`, `/nl/…`), each page's forms follow that page, including forms embedded in Portable Text. The form definition itself is not translated, so such a site creates one form per language and embeds the matching one; only the plugin's own texts switch automatically.
- With object locales (`{ path: "nederlands", codes: ["nl-NL"] }`), `Astro.currentLocale` is the first code (`nl-NL`), which matches the `nl` catalog by language tag.
- A page whose language does not come from the URL (manual routing) gets the default locale; a template can pass `locale`, a Portable Text embed cannot.
- `setCustomValidity` is cleared on input, so a corrected field validates again.

## Verification

- Render tests for `FormEmbed.astro`: English output unchanged without `i18n`; `Astro.currentLocale` `nl` gives Dutch texts; the `locale` prop beats it; a form's own labels win; a Portable Text embed follows `Astro.currentLocale`. A site with `locales: ["en", "nl"]` renders the same page under `/en/` and `/nl/` in each language; an object locale with a custom path gives the catalog of its first code.
- Client tests: busy, success, error, progress and validation texts come from the form's `data-` attribute; `_locale` is serialized into `data`; a refused submission shows the route's message; Turnstile gets `language`.
- Submit route tests: field errors in Dutch with `_locale: "nl"`; English without it or with an unknown value; `_locale` is not stored.
- Admin test: a new form created with the admin in Dutch stores a Dutch submit label and confirmation message.
- A test that every catalog has the same keys and placeholders as English.
- Manual: a Dutch site with a multi-page form in an English browser, a required field left empty, an invalid phone number and a refused submit, checked with a screen reader.
