---
"emdash": patch
"@emdash-cms/admin": patch
---

Changes which redirects plugin routes declared with `response: "raw"` can return. A redirect can no longer make the browser repeat a request other than `GET` or `HEAD`: EmDash now answers `500` when a raw route returns `307` or `308` with a `Location` header for such a request, or `301` or `302` for a request other than `POST`.

If a raw route redirects after a form submission or other write, return `303 See Other` instead. The browser follows it with `GET`. Redirects in response to `GET` and `HEAD` requests are unchanged.

The Portable Text block editor no longer follows redirects when it loads select options from a plugin's `optionsRoute`. The route must answer with the options directly. The editor also requests options only when `optionsRoute` is a valid plugin route name, such as `forms/list`, that stays inside the plugin's own routes, and when the plugin ID contains only lowercase letters, digits, `_` and `-`. Otherwise it sends no request and shows the field's static `options`.
