---
"@emdash-cms/admin": patch
---

Fixes the word count and reading time under the editor for Thai, Lao, Khmer and Myanmar text. These scripts leave spaces between phrases rather than words, so a Thai paragraph counted as only a few words and "min read" came out several times too short. The footer now counts the words themselves. Counts for other languages are unchanged.

The blog templates now count these scripts the same way in the reading time they publish, so the editor and the site agree. A site already created from a blog template keeps its own copy of `src/utils/reading-time.ts` and can copy the updated file from the template to get the same fix.
