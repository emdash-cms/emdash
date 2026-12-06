---
"emdash": patch
"@emdash-cms/admin": patch
---

Updates media uploads to use SHA-256 for content hashes. Existing SHA-1 hashes remain in place, and uploads still reuse matching media after verifying the stored bytes with SHA-256. No migration is required. Integrations that read media content hashes should accept both the `sha1:` and `sha256:` prefixes.
