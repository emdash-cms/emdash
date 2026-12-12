---
"emdash": patch
---

Fixes plugin hooks remaining active or missing on other warm runtimes after admin enable, disable, install, update, or uninstall actions. Writes and scheduled work check the plugin-state generation before dispatch; signed-in reads check at most once per second. Anonymous pages that read site settings refresh their contributions in the background when the roughly 30-second settings cache expires, without a foreground plugin-state query.

Runtimes apply only newer generations, so lagging replica reads cannot undo state already applied. If a generation or snapshot read fails, ordinary requests and scheduled work retain their last applied state and log the error; plugin routes return HTTP 503 instead. Observer refreshes do not replay lifecycle hooks.
