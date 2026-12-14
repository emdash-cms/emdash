---
"create-emdash": patch
---

Fixes the sandboxed plugins choice in `create-emdash` for Cloudflare templates that use `cloudflare.config.ts`. The choice now enables or comments out `LOADER: bindings.workerLoader()` under `worker.env`; templates without `cloudflare.config.ts` still get `worker_loaders` in `wrangler.jsonc`. If `cloudflare.config.ts` has no single-line `LOADER: bindings.workerLoader()` entry, `create-emdash` leaves the file unchanged and prints a warning asking you to add or remove the binding by hand.
