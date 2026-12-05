---
"@emdash-cms/registry-verification": patch
---

Fixes `verifyPackageReleaseRecords` and `inspectPackageReleaseRecords` so they fail with `RELEASE_EXTENSION_INVALID` when a release's `declaredAccess` contains an access category or operation that the release extension lexicon does not define. Unrecognized constraint keys inside a known operation are still accepted.
