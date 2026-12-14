---
"emdash": patch
---

Reduces database reads on public pages by loading taxonomy term lists only when a page requests them, rather than prefetching every taxonomy on HTML navigations. Assigning or removing terms from entries now preserves cached count-free term lists; term edits still refresh those lists, and assignment-dependent counts and entry terms still refresh on assignment changes. `getTaxonomyTerms()` continues to return complete lists. No migration or configuration change is required.

For rolling deployments, complete the upgrade before editing taxonomy terms: older instances cannot invalidate the new list cache on upgraded instances, so those edits may take up to the configured object-cache TTL to appear. See the [rolling-deployment freshness guidance](https://docs.emdashcms.com/deployment/object-cache/#rolling-deployments).
