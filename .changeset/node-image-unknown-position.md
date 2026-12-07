---
"emdash": patch
---

Fixes `/_image` requests on Node for EmDash media and fetched remote images failing with a 500 error when `position` is a value sharp does not recognise, such as `top left` (sharp spells it `left top`). The image is now cropped from the centre instead.
