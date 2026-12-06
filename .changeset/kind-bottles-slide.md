---
"emdash": patch
"@emdash-cms/admin": patch
---

Updates media content hashes to SHA-256 for uploads (including streamed uploads and upload confirmation), replacements, WordPress imports, seeds, and site transfer imports. Existing media keeps its `sha1:` hash. EmDash checks the stored bytes with SHA-256 before reusing a legacy match. No migration is required.

The `contentHash` field on media items in the REST API and plugin media APIs can start with either `sha256:` or `sha1:`. Update code that reads this field to accept both prefixes. If an admin tab was open during the upgrade, reload it to restore deduplication. Requests that supply only a SHA-1 hint receive a new upload target.
