---
"emdash": patch
---

Fixes image requests on Node failing with a 500 error when `position` is a value sharp does not recognise, such as `top left` (sharp spells it `left top`). The image is now cropped from the centre instead.
