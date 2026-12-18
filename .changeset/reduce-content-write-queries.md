---
"emdash": patch
---

Speeds up saving, autosaving, publishing, unpublishing, and scheduling content from the admin, REST API, and MCP by removing redundant database round-trips. The gain is largest on high-latency databases such as a remote D1 primary. Publish, unpublish, and schedule save the most on sites with no plugin registering a `content:beforePublish`, `content:beforeUnpublish`, or `content:beforeSchedule` hook.
