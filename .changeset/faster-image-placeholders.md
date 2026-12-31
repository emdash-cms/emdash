---
"emdash": patch
---

Reduces the CPU time needed to generate image placeholders during JPEG and PNG uploads and imports. For animated PNGs whose first decoded frame covers only part of the image, EmDash keeps the image dimensions and skips the placeholder.
