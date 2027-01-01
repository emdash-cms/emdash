---
"emdash": patch
---

Fixes duplicate positions when requests append items to the same menu or submenu at the same time. On PostgreSQL, this also fixes duplicate positions when one request replaces the menu items while another appends a top-level item.
