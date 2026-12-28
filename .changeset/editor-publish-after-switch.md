---
"@emdash-cms/admin": patch
---

Fixes **Publish**, **Unpublish**, **Schedule**, **Remove schedule** and **Change publication date** in the content editor when you open another entry before your unsaved edits finish saving. The action was sent for the entry you had moved to: Publish and Unpublish failed there, while a schedule or a publication date could change that other entry. If your edits were still waiting for an autosave and the other entry was in another collection, they were sent to that collection and failed to save. Each action, and the save before it, now applies to the entry you started it on.

Fixes **Publish** and **Unpublish** doing nothing when you switch entries while the same action is still running, both on the entry you open and on the first one when you go back to it. Edits made there counted as saved but were never sent. When you go straight back to the first entry, the action now shows as running until it finishes, so neither it nor another publishing action can start there.

Fixes saving an entry you move back to while **Publish** or **Unpublish** is still running on the previous one. Its next save went out without the check for changes made elsewhere, so it could overwrite another editor's changes without a warning.

Fixes **Discard changes** when you open another entry before the discard finishes. The editor also reset the entry you had moved to, replacing anything you had typed there since, and that entry's next save could fail with a conflict. If that entry had draft changes too, the confirmation stayed open over it, and confirming again after a failed discard discarded its draft.

Fixes the entry you move to turning read-only with "You no longer hold this entry" when another editor's lock refuses a publish, unpublish, schedule, publication date or discard you started on the previous entry.
