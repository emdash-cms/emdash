---
"emdash": minor
---

Updates `<EmDashHead>`, sitemaps, and public page metadata to emit normalized canonical URLs on every page and a single connected Schema.org `@graph` JSON-LD block.

#### Connected JSON-LD `@graph` (default structured data change)

Previously, `<EmDashHead>` emitted a single standalone `BlogPosting` object on article pages (with an inline `Organization` publisher) or a single `WebSite` object on other pages:

```json
{
	"@context": "https://schema.org",
	"@type": "BlogPosting",
	"@id": "https://example.com/posts/hello#article",
	"headline": "Hello",
	"publisher": {
		"@type": "Organization",
		"@id": "https://example.com/#organization",
		"name": "My Site"
	}
}
```

`<EmDashHead>` now emits one connected `@graph` containing `Organization` (publisher), `ImageObject` (site logo and primary image), `WebSite`, `WebPage` (or `CollectionPage`, `ProfilePage`, `SearchResultsPage`), `BreadcrumbList`, `Person` (authors), and article (`BlogPosting`, `Article`, or `NewsArticle`) nodes linked by `@id`:

```json
{
	"@context": "https://schema.org",
	"@graph": [
		{
			"@type": "Organization",
			"@id": "https://example.com/#organization",
			"name": "My Site",
			"url": "https://example.com"
		},
		{
			"@type": "WebSite",
			"@id": "https://example.com/#website",
			"publisher": { "@id": "https://example.com/#organization" }
		},
		{
			"@type": "WebPage",
			"@id": "https://example.com/posts/hello#webpage",
			"isPartOf": { "@id": "https://example.com/#website" }
		},
		{
			"@type": "BlogPosting",
			"@id": "https://example.com/posts/hello#article",
			"mainEntityOfPage": { "@id": "https://example.com/posts/hello#webpage" },
			"publisher": { "@id": "https://example.com/#organization" }
		}
	]
}
```

- Existing `site:social` values configured in **Settings > Social Links** now appear as `sameAs` URLs on the `Organization` publisher node automatically without re-saving settings.
- `datePublished` and `dateModified` now include explicit timezone offsets derived from the site timezone setting (preserving existing non-UTC offsets when already supplied).
- When `page.access` is set, article nodes emit `isAccessibleForFree`, and when `page.access.free === false` with a `selector`, also emit a `WebPageElement` paywall `hasPart` entry.
- Adds `seo.authorUrlPattern` to site settings (links author `@id` and `url` fields to author archive pages), `admin.seo.schemaType` (`BlogPosting`, `Article`, `NewsArticle`, or `WebPage`) to collection configuration, and `authors` / `graphIds` to `PublicPageContext`.

#### Extending or restoring the previous structured data

- Adds `{ kind: "jsonld-node", id, mode: "replace" | "merge" | "remove", node? }` to `PageMetadataContribution` so plugins can extend, replace, or remove individual core graph nodes while preserving `@id` references.
- Exports `graphId()` from `emdash/page` (accepts `event.page` directly in `page:metadata` hooks to look up core `@id` values, including subpath bases and author archive URLs).
- To keep the previous standalone JSON-LD block instead of the core `@graph`, return a `{ kind: "jsonld", id: "primary", graph: ... }` contribution from a `page:metadata` hook. It still replaces the entire core graph.

- Direct callers of `generateBaseSeoContributions()` from `emdash/page` also receive the `primary` graph by default. To keep standalone JSON-LD, pass `{ includeJsonLd: false }` as the fourth argument and append a `jsonld` contribution with `id: "primary"` and the `graph` returned by `buildBlogPostingJsonLd()` or `buildWebSiteJsonLd()`.

#### Canonical URLs and sitemaps

- `<EmDashHead>` now always emits `<link rel="canonical">` and `og:url` even when the template or SEO panel omits an explicit canonical, including custom routes such as search and 404 pages.
- `ctx.content.getPublicUrl()` now prefers the stored Site URL, including its path, over the deployment origin. If the two hosts differ, check the Site URL before upgrading. With no stored URL, the plugin's existing site origin remains the fallback.
- `<EmDashHead>` uses the first valid plugin canonical, then the SEO panel canonical, then the template canonical. Plugins can still override `og:url` independently. Otherwise it uses the entry URL from `resolveEntryPublicUrl()` when available, or the request URL with the site origin and Astro's `trailingSlash` setting.
- Fragments and query parameters are stripped from request-derived canonical URLs by default. Pass `canonicalQueryParams` (for example `["cursor"]`) to `createPublicPageContext()` on paginated or filtered routes to keep specific parameters, or pass an explicit `canonical` to preserve a custom route's path and query parameters (with fragments and host credential parameters stripped).
- Collection XML sitemaps (`/sitemap-{collection}.xml`) and HTML `hreflang` alternate links now exclude entries whose SEO panel canonical override points to a different URL, so sites using canonical overrides for syndicated or duplicate content will see fewer URLs listed in their sitemaps and alternates (and no `hreflang` links when the current entry itself points elsewhere).

#### Deprecations and new exports

- **Deprecated:** `buildBlogPostingJsonLd` and `buildWebSiteJsonLd` from `emdash/page` (still exported for compatibility; use `buildCorePageGraph` instead).
- **Added exports:** `resolveEntryPublicUrl` from `emdash` and `emdash/seo`, canonical URL helpers (`normalizeCanonicalPath`, `normalizeCanonicalUrl`, `buildRequestCanonicalUrl`, `resolveExplicitCanonicalUrl`, `canonicalUrlsMatch`, `resolvePageCanonicalUrl`) from `emdash/seo`, `graphId` from `emdash` and `emdash/page`, plus `buildCorePageGraph`, `applyJsonLdNodeContributions`, `sanitizePublicAuthor`, `resolveAuthorArchiveUrl`, and `formatIsoDateWithTimezone` from `emdash/page`.
