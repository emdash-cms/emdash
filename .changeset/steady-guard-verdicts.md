---
"@emdash-cms/plugin-ai-moderation": patch
---

Fixes AI moderation approving comments when Llama Guard returns no usable verdict. A missing or unrecognized response is now treated as a classification failure, and an `unsafe` verdict that names no categories holds the comment for review. Previously, both cases counted as clean, so `autoApproveClean` published the comment.
