---
"@emdash-cms/admin": patch
---

Updates every page-level tab bar in the admin to the same segmented tabs: content lists, Comments, Redirects, Media Library providers, Calendar views, Sidebars settings and plugin details. Tabs sit on their own row under the page title, and counts show in a small pill after the label. On content lists, the first tab names the collection, such as "All posts", and Trash has a trash icon. Content lists, Comments and Redirects now keep the selected tab in the URL (`?tab=trash`, `?status=spam`, `?tab=404s`), so reloading the page or sharing the link opens the same tab.
