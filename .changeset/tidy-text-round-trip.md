---
"emdash": patch
---

Fixes JSON-looking values in `string`, `text`, and `slug` fields appearing blank and blocking saves in the admin editor. Editing another field before publishing no longer strips their whitespace or rounds large JSON numbers.

REST content API, MCP, and plugin content reads backed by the content repository now return these values as strings rather than parsed objects or arrays. Clients that need structured data should use a `json` field or explicitly parse the returned string. Site/template loader reads and the sandboxed plugin fallback keep their existing JSON-parsing behavior.

Pending drafts created before this update may already contain incorrectly parsed values and still fail to save. Preserve any wanted draft edits, then discard and recreate an affected draft from the live entry, or restore the original text manually. Text already rewritten on publication cannot be recovered by this update.
