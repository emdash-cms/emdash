---
"emdash": patch
---

Fixes `emdash site export` accepting an export whose file index lists the same file content under more than one path. Such an index never comes from a valid export. The command now stops with `TRANSFER_MANIFEST_INVALID` before downloading any files.
