---
"emdash": patch
---

Fixes `emdash doctor`, `emdash export-seed`, and the Vite dev watcher for Cloudflare sites using `cloudflare.config.ts` and `.cloudflare/` local state (such as projects on `@astrojs/cloudflare` 15):

- `emdash doctor` inspects `cloudflare.config.ts` (requires `@cloudflare/config` in the project, defaulting to `production` mode with an optional `--cloudflare-mode <name>` override) and prints `cloudflare.config.ts`-formatted fixes for missing Worker entrypoints and Cron Triggers.
- `emdash export-seed` discovers local D1 SQLite files in `.cloudflare/state/v3/d1/miniflare-D1DatabaseObject` alongside `.wrangler/state/v3/d1/miniflare-D1DatabaseObject`. If local D1 SQLite files exist in both directories, `emdash export-seed` stops and lists both paths so you can select one explicitly with `--database <path>`.
- The Astro integration ignores `**/.cloudflare/**` in Vite's dev file watcher alongside `**/.wrangler/**`.
