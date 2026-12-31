---
"emdash": patch
---

Fixes generated content types (`emdash types` and the `emdash-env.d.ts` file written in development) for select and multi-select fields whose options contain a double quote, backslash, or line break. Such an option previously produced a declaration file that did not parse, which left every collection in the file untyped; options are now emitted as correctly escaped string literals.
