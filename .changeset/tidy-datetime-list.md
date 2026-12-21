---
"@emdash-cms/admin": patch
---

Fixes content lists showing datetime fields on a different calendar day from the editor when the browser and site timezones differ. Custom datetime columns and datetime fields used as the Date column now use the site timezone; system timestamps keep their existing display behavior.
