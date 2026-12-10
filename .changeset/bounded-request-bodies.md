---
"emdash": patch
"@emdash-cms/cloudflare": patch
---

Fixes API request size limits being bypassed by chunked or understated-`Content-Length` bodies: EmDash now counts the bytes a request actually sends and answers `413` once a route's limit is passed, instead of reading the body into memory in full.

API routes that take a JSON, text or form body accept up to 10 MiB, the limit JSON routes already applied when a request declared its length. Routes with their own limits keep them, now counted on actual bytes:

- Media uploads and replacements: the configured `maxUploadSize`, plus 64 KiB for multipart framing and form fields. Uploads to a media provider now follow the same body limit; before, only the file inside the body was checked, after the whole body had been read.
- Direct media uploads to a pending item and site import package files still stream to storage and are limited by their declared size, as before.
- Site import manifests: 8 MiB, as before.
- Plugin routes that declare a request body: their declared `maxBytes` (1 MiB by default, at most 8 MiB), as before.

These routes had no limit before and now have one:

- Plugin routes without a request declaration: 100 MiB. This leaves room for form submissions from `@emdash-cms/plugin-forms`, which send each attached file of up to 10 MiB base64-encoded in the JSON body; a submission with seven files at that size still fits.
- The MCP endpoint: room for a base64-encoded file of `maxUploadSize`, plus 10 MiB (about 77 MiB with the default 50 MB upload limit).
- WordPress import analysis and execution: 256 MiB.
- OAuth token, client registration and consent, theme preview, and the AI Search snippet endpoint in `@emdash-cms/cloudflare`: 10 MiB.

These limits are fixed and cannot be changed in configuration; only the MCP and media limits follow `maxUploadSize`. A WordPress site whose export is larger than 256 MiB can be imported with the EmDash Exporter plugin instead of a WXR upload.

An oversized body returns `PAYLOAD_TOO_LARGE`, the code JSON routes already used, with status `413`. Endpoints with their own error format keep it: plugin routes return `INVALID_PLUGIN_REQUEST`, media provider uploads `FILE_TOO_LARGE`, site import manifests `TRANSFER_LIMIT_EXCEEDED`, the OAuth token and client registration endpoints an OAuth error (`invalid_request` and `invalid_client_metadata`), the OAuth consent form an error page, the MCP endpoint a JSON-RPC error, and the AI Search snippet endpoint `{ "success": false, "error": "Request body too large" }`.
