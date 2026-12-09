---
"@emdash-cms/plugin-test": patch
---

Fixes `emdashPluginTest()` failing to resolve `virtual:emdash/build-time` when plugin tests load `emdash` modules that read the build timestamp.
