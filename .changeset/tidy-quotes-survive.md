---
"@emdash-cms/gutenberg-to-portable-text": patch
---

Fixes WordPress quote imports losing text stored in nested paragraph blocks. Quotes now retain each paragraph and append HTML citations. Older inline-paragraph quotes also retain their HTML citations, which were previously omitted; citation attributes remain supported. Existing entries need manual repair using the original WordPress content. Importing the same export again through the admin skips existing entries and does not restore their missing quote text.
