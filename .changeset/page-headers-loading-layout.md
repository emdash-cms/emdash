---
"@emdash-cms/admin": patch
---

Fixes content jumping when the General, SEO, Backups, Plugins and Redirects pages finish loading. The Save button shows, disabled, while settings load, Backups keeps the button's space when no backup storage is configured, the Plugins header shows its description and reserves its plugin count and a row for its actions, and the Redirects tab reserves its count badge. On phones narrower than about 380 px, or with longer translations, the Plugins actions can still wrap to a second line when both the Registry link and Check for updates show. A Redirects count of 10 or more still widens its badge slightly.
