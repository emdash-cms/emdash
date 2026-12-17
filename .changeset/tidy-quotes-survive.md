---
"@emdash-cms/gutenberg-to-portable-text": patch
---

Fixes WordPress quote imports losing text stored in nested paragraph blocks. Quotes now retain each paragraph and append HTML citations. Older inline-paragraph quotes also retain their HTML citations, which were previously omitted; citation attributes remain supported. Previously imported content is not repaired automatically; reimport it from WordPress to recover missing quote text.
