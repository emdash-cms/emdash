---
"@emdash-cms/admin": patch
---

Fixes three admin labels that languages could not translate independently from other labels with the same English word: the **Source** column header on the redirects table (shared with origin/source labels), the **Indexed** database index switch in the field editor (shared with the **Indexed** label for the date a plugin release was indexed in the plugin registry), and the **Archives** file type preset for file and image fields (shared with the **Archives** widget). Each can now be translated on its own, and shows in English until a language translates it.
