# @emdash-cms/plugin-atproto

Publishes EmDash content to the AT Protocol as [standard.site](https://standard.site) records, with optional Bluesky cross-posting.

The plugin builds `site.standard.publication` and `site.standard.document` records from your content and writes them to the account's PDS. Cross-posting creates an `app.bsky.feed.post` alongside each document.

## Setup

Configure it from the **AT Protocol** page in the admin: handle, app password, PDS host, publication name, and the collections to syndicate (defaults to `posts`). The app password is declared as a secret setting, so it is encrypted with `EMDASH_ENCRYPTION_KEY` rather than stored in plain text.

The plugin is sandboxed and needs a sandbox runner on the host; without one it will not load.

## Verification

standard.site links a publication back to its domain with two checks. Only one of them is the plugin's to make.

### Publication

The domain must answer `/.well-known/site.standard.publication` with the AT-URI of the publication record — the URI is shown on the plugin's status page:

```
GET https://example.com/.well-known/site.standard.publication

at://did:plc:…/site.standard.publication/…
```

**The plugin cannot serve this itself.** EmDash mounts plugin routes under `/_emdash/api/plugins/<id>/`, and the verification path is fixed at the domain root, so the site has to answer it. On Astro, a route file works and can read the URI the plugin stored, so the value follows a re-sync and each environment answers for its own publication:

```ts
// src/pages/.well-known/site.standard.publication.ts
import { DatabaseSync } from "node:sqlite";
import type { APIRoute } from "astro";

const OPTION = "plugin:atproto:state:publicationUri";

export const prerender = false;

export const GET: APIRoute = () => {
	const db = new DatabaseSync(process.env.DATABASE_PATH ?? "./data.db", { readOnly: true });
	const row = db.prepare("SELECT value FROM options WHERE name = ?").get(OPTION) as
		| { value?: string }
		| undefined;
	db.close();

	const uri = row?.value ? (JSON.parse(row.value) as unknown) : null;
	if (typeof uri !== "string") return new Response("Not configured\n", { status: 404 });
	return new Response(uri, { headers: { "content-type": "text/plain; charset=utf-8" } });
};
```

A static file at `public/.well-known/site.standard.publication` also works if you would rather write the URI down once.

### Document

The plugin handles this half: syndicated entries get a `<link rel="site.standard.document" href="at://…">` in `<head>` through the `page:metadata` hook. Nothing to add.

## Behaviour worth knowing

- Only published entries syndicate; a save that still has a pending draft is skipped.
- Documents are corrected on the next update or re-publish. Re-syncing the publication only rewrites the publication record.
- `deleteOnUnpublish` and `syncOnUpdate` control what happens on unpublish and edit; both default to the conservative choice.
