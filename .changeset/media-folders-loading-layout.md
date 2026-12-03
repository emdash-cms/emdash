---
"@emdash-cms/admin": patch
---

Fixes media jumping in the Media Library and the media picker while folders load. Both now show one loading indicator until they know whether folders come first, so media appears in its final position. The Media Library keeps its toolbar while media loads, and searching keeps the current folders on screen, but not clickable, until the new results arrive.
