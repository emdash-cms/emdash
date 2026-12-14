---
"@emdash-cms/admin": patch
---

Fixes plugin admin page notifications covering the header and showing content through their background in dark mode. Notifications now use the shared accessible toast region with a solid surface and a dismiss button, and remain visible until dismissed, another interaction starts, or the page is left instead of disappearing after four seconds.
