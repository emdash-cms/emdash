---
"emdash": patch
---

Fixes portfolio template setup failing when a required Unsplash cover image returns an HTTP error or its download is interrupted. The portfolio templates opt their public cover URLs into `$media.fallback: "external"`, allowing setup to finish with an external image reference rather than a `NOT NULL` error. Existing portfolio projects must add `"fallback": "external"` to their public cover `$media` references or copy the updated seed; upgrading `emdash` alone does not update seed files.

Custom seeds can opt individual public URLs into this fallback in any seed application path, including `emdash seed`, setup, and programmatic calls. It applies to required and optional fields, creates no media-library item, and may leave a broken image until the URL recovers or is replaced. Only opt in URLs intended for publication: their full URL can appear in public HTML. Without opt-in, failed downloads still leave fields empty. URL-policy and DNS errors, local-file errors, and storage or database failures do not use the fallback.
