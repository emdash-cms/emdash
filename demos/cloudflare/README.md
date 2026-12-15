# EmDash Cloudflare Demo

This demo shows EmDash running on Cloudflare Workers with D1 database.

Uses Astro 7 + `@astrojs/cloudflare` v15 which runs the real `workerd` runtime in development.

## Setup

1. Start the dev server:

```bash
pnpm dev
```

EmDash runs migrations automatically on first request, so no manual migration or DB-create step is needed. `cf deploy` provisions the D1 database on first deploy.

2. Open http://localhost:4321/\_emdash/admin

## Edge HTML cache (Workers Caching)

This demo uses **native Workers Caching**:

| Piece                | Where                                                              |
| -------------------- | ------------------------------------------------------------------ |
| Platform cache on    | `cloudflare.config.ts` → `cache: { enabled: true }`                |
| Astro cache provider | `cacheCloudflare()` from `@astrojs/cloudflare/cache`               |
| Public page TTLs     | `routeRules` in `astro.config.mjs`                                 |
| Purge                | `cache.purge()` from `cloudflare:workers` (no zone ID / API token) |

Object/query caching (`objectCache: kvCache({ binding: "CACHE" })`) is a separate layer and is optional.

## Preview

After building, you can preview with the real Workers runtime:

```bash
pnpm build
pnpm preview
```

## Deployment

```bash
pnpm run deploy
```

This builds and deploys to Cloudflare Workers with `cf deploy --prebuilt`. EmDash handles migrations automatically on startup.

## Notes

- `astro dev` uses `workerd` (the real Workers runtime), so development matches production
- `@astrojs/cloudflare` generates binding types automatically into `.cloudflare/types/index.d.ts` during dev and build
- No `platformProxy` config needed, as Astro handles this automatically
