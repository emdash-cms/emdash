---
"emdash": patch
---

Fixes images on sites that use Astro route caching with a route rule covering `/_image` or the media file route. A `304 Not Modified` answer to one browser's revalidation could be stored by the route cache and served to every visitor until the rule's `maxAge` expired, which broke the image for them. The route cache no longer stores `304` responses on any route, or any response other than `200` from the image endpoint route (`/_image` or your `image.endpoint.route`), such as a `404` for a missing file or an error. This applies whichever image endpoint serves the route, including a custom one.
