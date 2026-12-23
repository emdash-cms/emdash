---
"emdash": patch
---

Fixes plugin cron tasks losing their new schedule when the `cron` hook calls `ctx.cron.schedule()` for the task that is running. A one-shot task that scheduled its next run this way was deleted when the hook finished and never ran again, and a recurring task ran at its old time instead of the new one. The schedule and data set inside the hook are now kept, also when the hook fails afterwards.
