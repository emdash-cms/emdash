---
"emdash": patch
---

Limits the size of each attachment the WordPress importer downloads to the site's `maxUploadSize` (50 MB by default). An attachment over the limit is now reported as failed with "File exceeds the upload size limit", and the importer stops downloading it, instead of reading the whole file into memory. To import larger attachments, raise `maxUploadSize` in the EmDash integration options before running the import.
