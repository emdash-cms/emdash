---
"emdash": minor
---

Adds `media.failed` to the result of `applySeed()`: how many of the seed's `$media` references named a file that couldn't be read, downloaded or stored. They still count in `media.skipped` too, which also holds files that were already in the library. `emdash seed` warns when there are any.
