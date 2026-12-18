---
"@emdash-cms/admin": patch
"@emdash-cms/internal-utils": patch
---

Fixes the Vietnamese letter `đ` being dropped from identifiers that the admin generates from a label. A collection, field or taxonomy labelled `Đường dẫn` now gets the suggested identifier `duong_dan` instead of `uong_dan`, and a section titled `Đồng Tháp` gets the suggested slug `dong-thap` instead of `ong-thap`. Existing identifiers and slugs do not change.
