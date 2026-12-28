---
"emdash": patch
---

Fixes the Archives widget to group posts by month and year in the site's timezone setting, or UTC when none is set, instead of the server's timezone. A post published near midnight at the start or end of a month could be counted and linked under a different month from the date shown in Recent Posts.
