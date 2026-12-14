---
"emdash": patch
---

Reduces database work on cold starts and idle scheduler ticks, especially on Cloudflare Workers with a per-minute Cron Trigger. Migration readiness uses a single indexed lookup instead of counting the full migration history, and plugin storage index checks share one registry read per synchronization pass. Scheduler heartbeats are written at most once every two minutes while retaining the five-minute stale threshold.
