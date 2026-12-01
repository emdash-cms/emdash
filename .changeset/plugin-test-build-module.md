---
"@emdash-cms/plugin-test": patch
---

Supports the `devServer` flag that `emdash` now reads from its build module, so plugin tests keep running against the current `emdash` runtime. Tests run as built output, not under `astro dev`.
