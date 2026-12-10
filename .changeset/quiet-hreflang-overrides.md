---
"emdash": patch
---

Speeds up `<EmDashHead>` on multilingual sites when plugins provide alternate links for every configured locale and `x-default`, avoiding redundant database lookups. Partial plugin overrides still receive core-generated links for missing locales.
