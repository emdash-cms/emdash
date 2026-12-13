---
"emdash": patch
"@emdash-cms/admin": patch
"@emdash-cms/internal-utils": patch
---

Fixes auto-generated slugs keeping Latin diacritics, so editors writing in Czech, Vietnamese, Hungarian and other accented Latin-script languages no longer have to correct every new slug by hand. A new entry titled `Začínáme s EmDash` now gets the slug `zaciname-s-emdash`, and `Đồng Tháp` gets `dong-thap`. Letters without a base form are spelled out (`ß` → `ss`, `æ` → `ae`, `ø` → `o`, `ł` → `l`, `đ` → `d`), with no language-specific rules, so German `ä` becomes `a`.

This applies to the slug EmDash proposes for new content entries, taxonomy terms and sections, in the admin and on the server. Titles in other scripts, such as `東京` or `Привет мир`, keep their native-script slugs.

Existing slugs do not change, and a slug you type or supply through the API is saved as written, accents included. The exported `slugify()` helper is also unchanged, so URLs that templates build with it stay the same.
