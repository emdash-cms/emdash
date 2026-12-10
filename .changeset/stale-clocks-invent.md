---
"emdash": patch
---

Fixes `PUT /_emdash/api/admin/bylines/:id` clearing the bio, avatar, website, and linked user when those fields are omitted. Partial updates now preserve existing values; send an explicit `null` to clear a field.
