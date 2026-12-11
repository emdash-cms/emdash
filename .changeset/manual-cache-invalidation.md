---
"emdash": minor
"@emdash-cms/admin": minor
---

Adds manual cache invalidation across the REST API (`POST /_emdash/api/settings/cache/invalidate`), `EmDashClient.invalidateCache()`, the `emdash cache invalidate` CLI command, and a **Cache** page under **Settings** in the admin so administrators and scripts can refresh cached pages and object cache entries after changes made outside EmDash.

Run the CLI with your site URL (`--url` or `EMDASH_URL`) and an API token holding `settings:manage` to invalidate entries, exact paths, custom tags, or all EmDash content and chrome caches:

```sh
npx emdash cache invalidate --url https://example.com --entry posts/hello-world
npx emdash cache invalidate --url https://example.com --path /blog
npx emdash cache invalidate --url https://example.com --tag all
npx emdash cache invalidate --url https://example.com --all
```

In the admin, **Settings > Cache** provides actions to refresh all EmDash content, chrome, and object caches (with an option to also invalidate pages tagged `all`) or refresh a single exact URL path without query parameters.

Prefer `--entry` in scripts because `--all` costs several purge requests. Requests are capped at 100 targets and, when route caching is enabled, 10 purge requests per call. When no route cache provider is configured (including `astro dev`), `routeCache` reports `not_configured` while object cache invalidation still applies when an object cache is active. Each successful request records a `cache_invalidate` audit entry; if writing the audit entry fails after caches are cleared, the endpoint returns `500 CACHE_INVALIDATE_AUDIT_FAILED` with `details` reporting `invalidated`, `routeCache`, and `objectCache`. The CLI exits with status `1` on validation, authentication, provider, or audit errors.
