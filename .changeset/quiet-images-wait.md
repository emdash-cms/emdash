---
"emdash": patch
---

Updates how `/_image` handles requests on Node.js:

- Images that are not EmDash media go to the image endpoint your adapter configured, so `@astrojs/node` reads bundled images from the build output.
- Images from other sites are fetched by EmDash itself, without the visitor's request headers, and only from hosts allowed by `image.domains` or `image.remotePatterns`. Every redirect must lead to an allowed host too, and never to an EmDash media route. A fetch that takes longer than 10 seconds answers `504`.
- With an adapter that does not read images from disk, a bundled image is fetched from your configured `siteUrl` (or `EMDASH_SITE_URL`). Without one, `/_image` answers `404` for it, so set `siteUrl` if you use such an adapter.
- An SVG opened directly at its `/_image` URL downloads instead of displaying; SVGs in `<img>` tags still render. A cached SVG is only confirmed as current by its `ETag`, not by date.
- The endpoint processes a limited number of images at once, with separate limits for images fetched from other sites and images read locally. Other requests wait, and when too many are waiting it answers `503` with `Retry-After`.
- A width or height above 4000 pixels returns the original image for media read from storage, and is scaled down to fit 4000 pixels for other images. For images that are not EmDash media, a width or height that is not a positive number answers `400`.
- AVIF renditions are served as `image/avif`.
- With `images: false` or a custom image endpoint, a configured site URL no longer adds the media route to `image.remotePatterns`, so EmDash media renders as a plain `<img>` there.
