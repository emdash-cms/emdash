---
"@emdash-cms/admin": patch
---

Updates the admin's **Save**, **Publish** and **Unpublish** buttons to confirm their action in place: the label gives way to a spinner, then to a check mark once the server accepts the change. The buttons keep their size and keyboard focus while they work, and a failed save or publish returns to the label without a check mark. Publishing an entry with unsaved edits now shows its progress on the publish button only.
