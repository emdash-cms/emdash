---
"@emdash-cms/registry-verification": minor
---

Fixes provenance verification rejecting delegated releases when a GitHub owner or repository name differs in casing between the package profile and build attestation. Workflow paths and refs remain case-sensitive.

Adds `repositoryUrlsMatch(left, right)` to the main and `/repository` entry points so provenance consumers can use the same repository identity comparison. It returns `false` for unsafe URLs and ignores owner/repository casing only for GitHub repository URLs.
