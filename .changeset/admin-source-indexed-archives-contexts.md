---
"@emdash-cms/admin": patch
---

Fixes admin labels that a language could not translate differently from another label with the same English word: the **Source** column header on the redirects table and the **Source** repository link on marketplace plugin details (shared with origin/source labels), the **Indexed** database index switch in the field editor (shared with the **Indexed** release date label in the plugin registry), and the **Archives** file type preset for file and image fields (shared with the **Archives** widget). Each can now be translated on its own, and shows in English until a language translates it.
