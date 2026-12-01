---
"emdash": minor
"@emdash-cms/admin": minor
---

Adds controls to **Settings › Media usage tracking**. A **Tracking** switch turns tracking on and off, a table shows each collection's indexing progress, **Re-index** and **Retry** check a collection again, and **Details** shows what failed with an error ID that is also written to the server logs. Turning tracking on takes one confirmation: saves pause for about 30 seconds so saves already in progress can finish, then setup continues on its own.

Indexing now also runs in the site's scheduled task every minute, so it finishes without the settings page open. Work that keeps stopping before it finishes, as when a Worker runs out of memory, is now reported as failed with `MEDIA_USAGE_LEASE_EXPIRED` instead of being retried indefinitely, and indexing processes 200 entries per step instead of 1,000 to use less memory.

#### API changes

- Adds `GET /_emdash/api/admin/media-usage/status` for each collection's state and entry counts, deleted collections still being cleaned up, and the last failed step. The collection lists are empty unless tracking is on.
- Adds `POST /_emdash/api/admin/media-usage/collections/{slug}/reindex` and `POST /_emdash/api/admin/media-usage/collections/{slug}/retry`.
- Adds `POST /_emdash/api/admin/media-usage/deactivation`, which turns tracking off. While it runs, the activation `state` is `deactivating`; clients that check every state value should handle it.
- `POST /_emdash/api/admin/media-usage/activation` accepts a body without `writersDrained`, which starts setup after the 30-second pause. A body with `writersDrained: true` still starts setup immediately.
- A failed `POST /_emdash/api/admin/media-usage/activation` or `POST /_emdash/api/admin/media-usage/progress` returns `error.details.errorId`, the ID logged with the error.
- `EmDashClient` adds `mediaGetUsageStatus()`, `mediaReindexUsageCollection()`, `mediaRetryUsageCollection()` and `mediaTurnOffUsageTracking()`. `MediaUsageActivationStatus.state` includes `"deactivating"`, and `writersDrained` is optional in `MediaUsageActivationAdvanceInput`.
