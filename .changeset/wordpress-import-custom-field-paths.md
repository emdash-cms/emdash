---
"emdash": patch
---

Fixes `emdash import wordpress --execute` letting custom fields change converted content they should not touch. A custom field mapped to `status`, or to a nested field under `status`, no longer replaces the `draft` status of a post that is password-protected in WordPress. Custom field names that contain a `__proto__`, `constructor`, or `prototype` segment, such as `section.__proto__.title`, are now skipped instead of being written through to shared object properties.
