---
"emdash": patch
---

Limits site import, analysis, verification, and export steps by elapsed time as well as queries and bytes on all platforms, including Node.js and Cloudflare Workers. After five seconds, a step finishes its current unit and saves progress rather than starting more work. This can increase the number of requests on slow databases or storage, while reducing the risk of Workers CPU-limit failures during long transfers. A single unit can still exceed the platform limit; use Workers Paid and configure the deployed Worker's CPU limit for transfer workloads. This does not shorten the five-minute lease left by a platform-terminated request.
