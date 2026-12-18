---
"@emdash-cms/admin": patch
---

Fixes path-like slugs entered in the content editor remaining unchanged after blur. Editing `/My Entry/` and leaving the field now produces `My-Entry`. Whitespace around internal slashes is trimmed, and whitespace mixed with hyphens is collapsed: `docs / intro` becomes `docs/intro`, and `my - entry` becomes `my-entry`. Manually chosen letter case, Unicode characters, and whitespace-free path segments are preserved. Untouched slugs are not rewritten.
