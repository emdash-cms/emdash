---
"emdash": patch
---

Reduces database queries when saving, publishing, unpublishing, and scheduling content entries by skipping unnecessary relation and draft hydration during write authorization and policy checks when no content-policy hooks are registered.
