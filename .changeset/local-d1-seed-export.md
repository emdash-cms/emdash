---
"emdash": patch
---

Fixes `emdash export-seed` failing to find the local database in Cloudflare starter projects. When `--database` is omitted and `data.db` is absent, the command uses the single SQLite database in Wrangler's default local D1 storage directory. If multiple databases exist, it lists their paths and asks you to select one with `--database`.
