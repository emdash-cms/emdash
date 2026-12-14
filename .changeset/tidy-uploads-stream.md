---
"emdash": patch
---

Fixes excessive memory use for streamed media uploads on Node with local storage by writing incoming bytes to disk without buffering the whole file. Failed uploads leave existing files unchanged. Multipart upload and image replacement routes still buffer file data before passing it to storage.
