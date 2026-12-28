---
"emdash": patch
"@emdash-cms/admin": patch
---

Fixes WordPress imports so newly created entries receive local media IDs, dimensions, and low-quality placeholders, allowing responsive images to generate `srcset`. A media-only WXR import copies attachments without changing existing entries, while continuing a split import updates only unchanged entries created by that split import.

Use **Continue This Split Import** on the same page for the next part of a split WXR export; **Import Another File** starts an independent import. Imports with URL rewrite failures report errors on completion and retain acknowledged counts and warnings. A split WXR part containing only attachments can be imported for its media without importing its menus or taxonomy terms. Upgrading does not repair previous imports or reconstruct missing cross-part featured-image associations.

Media-only parts do not run the site-wide URL localization pass. After reloading the page or starting an independent import, earlier entries keep their WordPress URLs. To localize those URLs deliberately, use the authenticated `/_emdash/api/import/wordpress/rewrite-urls` API with a reviewed URL map and explicit collection list. This repairs URLs only, not missing image metadata.
