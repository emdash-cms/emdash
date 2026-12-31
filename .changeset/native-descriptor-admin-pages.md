---
"emdash": patch
---

Fixes native plugin admin pages declared only with `adminPages` on the plugin descriptor being missing from the admin sidebar and the Plugins list. The page loaded by its URL but had no menu link, and nothing warned about it. A native plugin's descriptor `adminPages` and `adminWidgets` now fill in `admin.pages` and `admin.widgets` when its `definePlugin()` definition leaves them out. Values in the definition still take precedence, so plugins that declare both are unchanged.
