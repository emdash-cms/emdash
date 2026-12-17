---
"@emdash-cms/plugin-audit-log": patch
---

Fixes audit entries dropping `event.actor.source` when a hook supplies it. The audit log now stores that value alongside `userId`, allowing changes made through different tools to be distinguished. This does not add source attribution to callers that omit it or backfill existing entries.
