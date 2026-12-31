---
"emdash": patch
---

Fixes scheduled backups retrying every minute after a failed or interrupted attempt, including Cloudflare Workers out-of-memory termination. Scheduled attempts now wait at least 23 hours before retrying, and concurrent ticks cannot start duplicate attempts. Maintenance records the scheduler heartbeat before starting a backup.

Backups still build the archive in memory. For large D1 databases, disable scheduled backups and use `wrangler d1 export` or D1 Time Travel instead.
