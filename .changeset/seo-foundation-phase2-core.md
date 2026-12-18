---
"emdash": minor
---

Updates `<EmDashHead>`, sitemaps, and public page metadata to emit normalized canonical URLs and a single connected Schema.org `@graph` JSON-LD block.

#### Canonical URLs and sitemaps

- Resolves canonical URLs automatically for content entries from their collection `url_pattern` and site URL, and for custom routes from the site origin and Astro's `trailingSlash` setting.
- Strips fragments and query parameters from canonical URLs by default. Pages with pagination or other identifying parameters can opt in specific parameter names through `page.canonicalQueryParams` (for example, `["cursor"]`).
- Excludes entries from collection XML sitemaps when their SEO canonical override points to a different URL.

#### Connected JSON-LD `@graph` and plugin extension API

- Replaces separate `<script type="application/ld+json">` blocks with one connected `@graph` containing `Organization`, `ImageObject` (logo and primary image), `WebSite`, `WebPage`, `BreadcrumbList`, `Person` (authors), and article nodes linked by `@id`.
- Formats `datePublished` and `dateModified` with explicit timezone offsets derived from the site timezone setting, and emits `isAccessibleForFree` with a `WebPageElement` paywall selector when `page.paywalled` is set.
- Adds `seo.authorUrlPattern` to site settings to link author `@id` and `url` fields to author archive pages, `admin.seo.schemaType` (`BlogPosting`, `Article`, `NewsArticle`, or `WebPage`) to collection configuration, and `authors` to `PublicPageContext`.
- Adds `{ kind: "jsonld-node", id, mode: "replace" | "merge" | "remove", node? }` to `PageMetadataContribution` and exports `graphId()` from `emdash/page` so plugins can extend or prune core graph nodes without replacing the whole graph. Existing `{ kind: "jsonld", id: "primary" }` contributions continue to override the entire graph.
