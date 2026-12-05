---
"emdash": patch
---

Fixes EmDash CLI commands printing raw control characters from site responses in interactive terminal output. Line breaks, escape sequences, and other control characters in keys, values, and cursors now appear as visible escapes such as `\n` and `\x1b`, as do the verification URL and code shown by `emdash login`. Output with `--json`, or when stdout is not a terminal, is unchanged.
