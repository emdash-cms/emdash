---
"emdash": patch
"@emdash-cms/admin": patch
---

Fixes a translated entry losing the byline credit of anyone who has no byline in its language when its bylines are edited in the admin or changed with the MCP tool `content_update`. The admin and `content_get` don't show such a credit, and saving a change to the other bylines deleted it. The credit now keeps its place and role, and appears once the person has a byline in that language. An empty `bylines` list in `content_update` still removes every credit.

REST content updates still replace every credit. A client that edits the list it read can send the new `keepHiddenBylines: true` with `bylines` to keep the credits that the response left out.
