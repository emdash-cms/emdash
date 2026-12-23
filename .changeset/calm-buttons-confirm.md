---
"@emdash-cms/admin": patch
---

Updates the admin's **Save**, **Publish** and **Unpublish** buttons to say what they're doing: **Save** becomes **Saving...**, then **Saved** once the server accepts the change, and **Publish** becomes **Publishing…**, then **Published**. The buttons keep their size and keyboard focus while they work, and a failed save or publish goes back to the original label. Publishing an entry with unsaved edits now shows its progress on the publish button only, and the editor's other actions change once the save or publish is confirmed.
