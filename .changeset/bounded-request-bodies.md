---
"emdash": patch
"@emdash-cms/cloudflare": patch
---

Fixes request body size limits so they apply to the bytes a request actually sends, not only to its declared `Content-Length`. A body sent with chunked transfer encoding, or with a `Content-Length` lower than its real size, is now refused with `413` once it passes its route's limit, instead of being read into memory in full.

API routes that take a JSON, text or form body accept up to 10 MiB, the limit JSON routes already applied when a request declared its length. Routes with their own limits keep them, now counted on actual bytes:

- Media uploads and replacements: the configured `maxUploadSize`, plus 64 KiB for multipart framing. Uploads to a media provider now follow the same body limit; before, only the file inside the body was checked, after the whole body had been read.
- Direct media uploads to a pending item and site import package files still stream to storage and are limited by their declared size, as before.
- Site import manifests: unchanged.
- Plugin routes that declare a request body: their declared `maxBytes`, as before.

These routes had no limit before and now have one:

- Plugin routes without a request declaration: 10 MiB.
- The MCP endpoint: room for a base64-encoded file of `maxUploadSize`, plus 10 MiB (about 77 MiB with the default 50 MB upload limit).
- WordPress import analysis and execution: 256 MiB.
- OAuth token, client registration and consent, theme preview, and the AI Search snippet endpoint in `@emdash-cms/cloudflare`: 10 MiB.

An oversized body returns `PAYLOAD_TOO_LARGE`, the code JSON routes already used. Routes that had their own code keep it: plugin routes return `INVALID_PLUGIN_REQUEST`, media provider uploads `FILE_TOO_LARGE`, and site import manifests `TRANSFER_LIMIT_EXCEEDED`, all with status `413`.

Auth provider routes can read bodies the same way: `emdash/api/route-utils` now exports `readRequestJson`, `readRequestText`, `readRequestFormData`, `readRequestBytes`, `BodyTooLargeError` and `bodyTooLargeResponse`.
