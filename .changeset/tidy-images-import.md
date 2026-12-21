---
"emdash": patch
"@emdash-cms/admin": patch
---

Fixes WordPress imports so newly created entries receive local image references, dimensions, and low-quality placeholders, allowing responsive rendering to generate `srcset`. Metadata updates are limited to verified import-created entries that editors have not changed; matching URLs in other entries can still be localized without replacing their existing dimensions or placeholders. Entry filenames and descriptions are retained, and missing filenames stay unset.

For split WXR exports, use **Import Another File** on the same page for the same site. The page retains and refreshes one-day rewrite authorizations so inline references can receive metadata when their attachments arrive in later parts. Signing and metadata requests are batched for large imports. Acknowledged progress is saved after each response, and failed metadata requests show errors while the final URL-only rewrite is still attempted. Invalid or expired authorizations also show warnings. Attachment-only imports leave menus and site settings unchanged. Upgrading does not repair old imports, and missing cross-part featured-image associations are not reconstructed.
