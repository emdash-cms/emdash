---
"emdash": patch
---

Fixes D1 sites that stayed on 503 "Database migrations are required" after the request applying migrations was cancelled, for example when the visitor closed the tab during the first request of a new site. A D1 migration run now renews a lease on the migration lock while it runs. When a run stops without releasing the lock and its lease has not been renewed for a minute, the next run takes the lock over and applies the pending migrations, starting with the one that was cut off. Locks taken by earlier versions have no lease and still need `emdash migrate --take-over-lock`. A cut-off migration that cannot run a second time still fails, now with a migration error instead of a held lock.
