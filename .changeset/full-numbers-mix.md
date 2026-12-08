---
"emdash": patch
---

Fixes slug-only updates through the content API and MCP bypassing save hooks. In collections with revisions, these updates now stage the slug in a draft instead of moving the published URL immediately, leaving the live URL and redirects unchanged until publication. Collections without revisions still update the slug immediately after save hooks run.
