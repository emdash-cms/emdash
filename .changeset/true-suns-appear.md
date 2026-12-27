---
"emdash": patch
---

Fixes sample-content setup failing when a required remote image returns an HTTP error or its download is interrupted. Seeds now keep an external reference to the original URL in these cases, so setup can finish even if a sample photo is unavailable. The image may remain broken until the URL recovers or you replace it.
