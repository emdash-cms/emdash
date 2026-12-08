---
"@emdash-cms/admin": patch
"emdash": patch
"@emdash-cms/cloudflare": patch
"@emdash-cms/sandbox-workerd": patch
---

Fixes requests from `EmDashClient` and the visual editor for items whose identifiers contain `$ & + , : ; = @`, such as a term slug `c++`, which now reach their route unchanged. API paths in the admin, `EmDashClient`, the visual editor and server-side upstream requests are built with one encoder, so an identifier always occupies exactly one path segment and cannot change which route a request addresses. Identifiers that already reached their route are sent as before, URLs sent to the plugin marketplace and the Cloudflare APIs keep the encoding they already had, and configured delivery domains are used as written.

A route still receives an encoded `/`, `?` or `#` in an identifier as `%2F`, `%3F` or `%23`, so items whose identifiers contain those characters, such as scoped plugin IDs like `@scope/name`, are still not found.
