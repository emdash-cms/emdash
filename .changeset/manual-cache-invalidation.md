---
"emdash": minor
---

Adds manual cache invalidation across the REST API (`POST /_emdash/api/settings/cache/invalidate`), `EmDashClient.invalidateCache()`, and the `emdash cache invalidate` CLI command so administrators and scripts can refresh cached pages and object cache entries after changes made outside EmDash.

Run the CLI with your site URL (`--url` or `EMDASH_URL`) and an API token holding `settings:manage` (plus `content:read` when targeting `--entry`) to invalidate entries, exact paths, custom tags, or all EmDash content and chrome caches:

```sh
npx emdash cache invalidate --url https://example.com --entry posts/hello-world
npx emdash cache invalidate --url https://example.com --path /blog
npx emdash cache invalidate --url https://example.com --tag all
npx emdash cache invalidate --url https://example.com --all
```

Prefer `--entry` in scripts because `--all` costs several purge requests. Requests are capped at 100 targets and, when route caching is enabled, 10 purge requests per call. When no route cache provider is configured (including `astro dev`), `routeCache` reports `not_configured` while object cache invalidation still applies when an object cache is active. EmDash attempts to record a `cache_invalidate` audit entry for each successful request; audit write failures are logged without failing the completed invalidation. The CLI exits with status `1` on validation, authentication, or provider errors.
