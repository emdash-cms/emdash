---
"@emdash-cms/admin": patch
---

Enables Finnish (Suomi) in the admin UI language picker on the sign-in page and in Settings. Browsers that prefer Finnish now select the Finnish admin automatically, and sites configured with Finnish send system emails (invite, sign-in, recovery, and domain-move notices) in Finnish. To exclude Finnish from the admin, set `admin.locales` without `"fi"` (for example, `admin: { locales: ["en"] }`).
