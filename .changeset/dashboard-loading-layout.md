---
"@emdash-cms/admin": patch
---

Fixes the dashboard jumping when its data loads. While loading, the Overview card shows a row for each metric the user can see, Recent Activity reserves the 10 items it lists, and Content shows a row for each collection. The cards and plugin widgets below them now stay in place on established sites. They can still move when posts are scheduled, which adds a Scheduled metric, or when a site has fewer than 10 recent items.
