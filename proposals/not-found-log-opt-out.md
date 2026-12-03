---
title: Turn off the 404 log
type: feature-plan
status: proposed
authors:
  - Matt Kane (@ascorbic)
discussion: null
created: 2026-12-03
---

# Turn off the 404 log

## Problem and user case

EmDash records every request that ends in a 404 response in `_emdash_404_log`. Each row stores the path, the `Referer` header and the `User-Agent` header, and repeat hits on a path update its hit count and last-seen time. The **404 Errors** tab on the **Redirects** page reads the log so an administrator can turn a missed path into a redirect or a gone (`410`) rule.

Some sites don't want the log, and today they can't turn it off:

- **Sites that track 404s elsewhere.** A site that reads 404s from its CDN analytics, its host's logs or a search console has no use for a second copy. The log still costs a database write for every 404, and bots probing for paths such as `/wp-login.php` or `/.env` cause a large share of those writes. On D1 each one is a write to the primary database.
- **Sites with strict data policies.** Referrer and user-agent strings can count as personal data. A site that has to justify every piece of visitor data it stores has to justify this one too, or remove it by hand.
- **Sites that hide the Redirects page.** `admin: { hiddenNavItems: ["redirects"] }` removes the page from the sidebar, but the middleware keeps writing a log that nobody reads.


## Proposed behavior

A site turns the log off in its EmDash config:

```js title="astro.config.mjs"
emdash({
	notFoundLog: false,
});
```

With `notFoundLog: false`:

- The redirect middleware doesn't write to `_emdash_404_log` for any request. Everything else the middleware does is unchanged: redirect and gone rules still match, redirect hit counts still update, and 404 responses are still cached for at most 60 seconds.
- Rows already in the log stay there. The **404 Errors** tab still lists them, and an administrator can still add a rule from one, clear the log, or prune old rows.
- The **404 Errors** tab says that logging is turned off in the site configuration. Without this, an empty tab would read as "no 404s happened".

Leaving the option out, or setting `notFoundLog: true`, keeps today's behavior.

## Goals

- Let a site stop writing to the 404 log with one option.
- Leave the default, and every site that doesn't set the option, unchanged.
- Leave existing log rows usable after logging is turned off.
- Make the admin tab say why no new 404s appear.

## Non-goals

- Retention settings, such as a different row cap or deleting rows after a number of days. The log keeps its current cap of 10,000 paths.
- Turning the log on or off from the admin. A config option is fixed at build time and needs no extra query on the logged-out request path. A site setting would.
- Deleting existing rows when logging is turned off. An administrator who wants them gone can clear the log from the tab.
- Changes to redirect rules or redirect hit counting.

## Interfaces and compatibility

- `EmDashConfig` gains an optional `notFoundLog?: boolean`, defaulting to `true`. Its JSDoc names the table and the admin tab it affects.
- The option joins the options schema in `packages/core/src/config/options-schema.ts` and the serialized config built by `buildSerializableConfig()` in `packages/core/src/astro/integration/index.ts`, so the middleware can read it from `virtual:emdash/config`. `VirtualConfig` in `packages/core/src/virtual-modules.d.ts` gains the field.
- The admin manifest gains a field that says whether the log is on, next to existing feature flags such as `coEditing`. The **404 Errors** tab reads it.
- The configuration reference (`docs/src/content/docs/reference/configuration.mdx`) documents the option. The "Redirects and the 404 log" section of `docs/src/content/docs/guides/seo.mdx` links to it.
- The change is additive. No stored data changes and there is no migration. The changeset for `emdash` names the option and what it stops, and the changeset for `@emdash-cms/admin` describes the new notice.
- The change is a bounded boolean opt-out like `toolbar: false`, so it is a feature plan, not an RFC. A later proposal can widen the type to accept more values without breaking sites that set a boolean.
- Query counts don't change for sites that keep the default. With `notFoundLog: false`, a 404 response makes one fewer write, done after the response today.

## Errors and edge cases

- A non-boolean value fails config validation with the option path, like other boolean options.
- A request that misses through a redirect to `/404` follows the same rule as a direct 404: no row with `notFoundLog: false`.
- Scheduled cleanup keeps capping the log. With logging off the table doesn't grow, so the cap never removes rows.
- A site that turns logging off and later back on resumes logging into the same table. Paths already in it keep their hit counts.

## Verification

- Middleware tests in `packages/core/tests/unit/astro/middleware-redirect.test.ts` check that:
  - a 404 writes a log row by default;
  - a 404 writes no row with `notFoundLog: false`;
  - a redirect to `/404` writes no row with `notFoundLog: false`;
  - redirect rules still match and record hits with `notFoundLog: false`.
- A config validation test checks that a non-boolean `notFoundLog` fails with its option path.
- A unit test of `buildSerializableConfig()` checks that the option reaches the serialized config.
- An admin test checks that the **404 Errors** tab shows the notice when the manifest says logging is off, and lists existing rows alongside it.
- The query-count snapshots don't change.
- Manual check in `demos/simple`: with `notFoundLog: false`, requesting a missing page adds no row to the **404 Errors** tab, and the tab shows the notice in English and Arabic.