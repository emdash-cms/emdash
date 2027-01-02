---
"emdash": patch
---

Fixes Recent Posts widget links on sites where the `posts` collection has a custom URL pattern, such as `/{year}/{month}/{slug}`. Without a URL template, the widget now links to each post's configured address instead of always using `/posts/<slug>`. These default links also follow Astro's `trailingSlash` setting, as menu links do.
