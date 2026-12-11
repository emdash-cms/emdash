---
"@emdash-cms/admin": patch
---

Adds a split Preview button in the entry editor: a caret beside **Preview** opens a menu that copies a longer-lived draft preview link (24-hour or 7-day) to the clipboard, for sharing drafts with reviewers who don't need the one-hour default. Minting reuses the preview-url endpoint's existing `expiresIn` support — no server route changes. Collections without draft previews, and every other Preview entry point, are unchanged.
