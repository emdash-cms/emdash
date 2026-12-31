---
"emdash": patch
---

Fixes code blocks that contain a line of three or more backticks, such as a Markdown example, splitting into several blocks when rich text is read and written back through the CLI, MCP content tools, `EmDashClient` or `portableTextToMarkdown` from `emdash/client`. Markdown output now fences these blocks with more backticks than the code contains; other code blocks still use three.
