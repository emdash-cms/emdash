---
"emdash": patch
---

Fixes slug-only updates through the content API and MCP bypassing draft revisions and save hooks. In collections with revisions, slug changes now leave the live URL and redirects unchanged until publication. API clients and MCP agents must publish after saving to move the URL; the PUT response's `item.slug` remains the live slug, and conflicting slugs are rejected at publish time.

Slug-only REST and MCP saves now run `content:beforeSave` in every collection with an empty `content` object; the submitted slug itself is not part of that hook's field patch. Collections without revisions still update the slug immediately after save hooks run.

In revision-enabled collections, explicit `slug: null` updates also stay in the draft until publication. Publishing clears the slug for non-routable collections and rejects a cleared slug for routable collections, rather than silently ignoring it.

This also applies to drafts that already contain a staged null slug before upgrading. To retain the current slug, save it explicitly before publishing. Scheduled publication refuses a cleared slug in a routable collection and clears its schedule; save a valid slug and schedule the entry again.
