---
"emdash": minor
"@emdash-cms/admin": minor
---

Redesigns **Settings › Media usage tracking** so administrators can follow indexing and debug problems without reading server logs. The page refreshes every second while setup, indexing, or cleanup is running, and a **Collections** table shows how many entries each collection has indexed. **Re-index** and **Retry** check a collection again. **Details** shows what failed and when, and for a failed step, the kind of error (such as `D1_ERROR`) and an error ID that is also written to the server logs. **Copy debug report**, in the status card's menu, copies the tracking, setup, and collection states, the last failure, and the entries that couldn't be indexed, as JSON without content, ready to paste into a bug report.

How indexing and setup run is unchanged.

#### API changes

- Adds `GET /_emdash/api/admin/media-usage/status` for each collection's state and entry counts, deleted collections still being cleaned up, and the last failed step with its error class and driver code (`cause`), never the error message. The collection lists are empty unless tracking is on.
- Adds `POST /_emdash/api/admin/media-usage/collections/{slug}/reindex` and `POST /_emdash/api/admin/media-usage/collections/{slug}/retry`.
- A failed `POST /_emdash/api/admin/media-usage/activation` or `POST /_emdash/api/admin/media-usage/progress` returns `error.details.errorId`, the ID logged with the error.
- `EmDashClient` adds `mediaGetUsageStatus()`, `mediaReindexUsageCollection()` and `mediaRetryUsageCollection()`.
