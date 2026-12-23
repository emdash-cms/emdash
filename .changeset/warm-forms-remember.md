---
"@emdash-cms/admin": patch
---

Fixes edits being lost in the General, SEO and Social settings, the backup schedule and the section editor when you kept typing while a save was running. The form now keeps those edits and offers **Save** again, also when the save renames the section. Clearing a section's description now saves the empty description; before, the old one came back on reload.
