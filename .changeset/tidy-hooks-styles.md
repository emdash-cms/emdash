---
"emdash": patch
---

Adds `emdash/ui/hooks` for importing `EmDashHead`, `EmDashBodyStart`, and `EmDashBodyEnd` in layouts without pulling in the Portable Text stylesheet. Change hook-only imports from `emdash/ui` to `emdash/ui/hooks`; existing imports remain supported. Continue importing content renderers such as `PortableText` from `emdash/ui` where needed.
