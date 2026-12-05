---
"emdash": patch
---

Fixes `emdash site export` accepting an export whose file index lists the same file content under more than one path. Such an index never comes from a valid export, and assembling it could write far more data to disk than was downloaded. The command now stops with `TRANSFER_MANIFEST_INVALID` before downloading any files.
