---
"@emdash-cms/admin": patch
---

Fixes **Publish**, **Unpublish**, **Schedule**, **Remove schedule** and **Change publication date** in the content editor when you open another entry before your unsaved edits finish saving. The action was sent for the entry you had moved to: Publish and Unpublish failed there, while a schedule or a publication date could change that other entry. If your edits were still waiting for an autosave and the other entry was in another collection, they were sent to that collection and failed to save. Each action, and the save before it, now applies to the entry you started it on.

Fixes the entry you move to while **Publish** or **Unpublish** is still running on the previous one. After Publish, the editor could show the previous entry's content there and drop anything you had typed. Its next save could fail with a conflict or, on an entry you moved back to, go out without the check for changes made elsewhere and overwrite another editor's changes without a warning.

Fixes **Publish** and **Unpublish** doing nothing on an entry the editor had to load while the same action was still running on the previous one, and on that previous entry when you went back to it. Edits made there counted as saved but were never sent. When you go straight back to the previous entry, the action now shows as running, and you can't publish, unpublish, schedule or change the publication date there until it finishes.

Fixes **Publish** putting old text live on an entry you go straight back to while its edits are still being saved. If you published it without typing there, the editor first saved the old text over your edits. **Unpublish**, **Schedule**, **Remove schedule** and **Change publication date** put the old text back the same way. Each action now keeps the edits that are being saved, and doesn't run if saving them fails.

Fixes **Schedule** and **Remove schedule** bringing old text back into the editor when you used them right after **Save** in a collection without revisions.

Fixes **Discard changes** when you open another entry before the discard finishes. The editor also reset the entry you had moved to, replacing anything you had typed there since, and that entry's next save could fail with a conflict. If that entry had draft changes too, the confirmation stayed open over it, and confirming again after a failed discard discarded its draft.

Fixes the entry you move to turning read-only with "You no longer hold this entry" when another editor's lock refuses a publish, unpublish, schedule, publication date or discard you started on the previous entry.
