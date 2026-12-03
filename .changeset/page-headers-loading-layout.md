---
"@emdash-cms/admin": patch
---

Fixes page content jumping on phones when the General, SEO, Backups and Plugins pages finish loading. Their headers now take their final shape from the start: the Save button shows, disabled, while settings load (Social Links matches), Backups keeps the button's space when no backup storage is configured, and the Plugins header shows its description and a placeholder for the plugin count, and keeps its actions row one button tall so Check for updates appearing doesn't push the list down. On phones narrower than about 380 px, or with longer translations, that row can still wrap to a second line when a site shows both the Registry link and Check for updates. The Redirects tab also reserves its count badge, so the 404 Errors tab no longer moves when the count arrives. A count of 10 or more still widens the badge slightly.
