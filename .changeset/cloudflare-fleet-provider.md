---
"@emdash-cms/cloudflare": minor
---

Adds `@emdash-cms/cloudflare/fleet`, the Cloudflare provider for `emdash-fleet`. It gives each site of a fleet its own Worker, D1 database, R2 bucket, KV namespace for sessions, Cron Trigger and custom domain, and reads its token from `CLOUDFLARE_API_TOKEN`.

```ts
import { cloudflare } from "@emdash-cms/cloudflare/fleet";
import { defineFleet } from "@emdash-cms/fleet";

export default defineFleet({
	name: "example-agency",
	provider: cloudflare({ accountId: "0123456789abcdef0123456789abcdef", d1Location: "weur" }),
	defaults: { layout: "shared", project: "./site" },
	sites: { bakery: { url: "https://bakery.example.com" } },
});
```

The provider reads both build formats of the Cloudflare adapter. A project with `cloudflare.config.ts` (`@astrojs/cloudflare` 15) is deployed as a per-site copy of its build with the project's Cloudflare CLI, `cf deploy --prebuilt`, which needs Node.js 22.23, 24.22 or 26.12, or a later release of the same major version. A project with a Wrangler config is deployed with the project's own Wrangler from a config the provider generates per site.

For a `repo` site, it writes the site's name, resources and custom domain into the `cloudflare.config.ts`, `wrangler.jsonc` or `wrangler.json` of the site's repository. It also turns off the workers.dev and preview URLs and removes the template's account ID and routes, and keeps the rest of the file with its comments. It edits a `cloudflare.config.ts` as text without running it, so a value it replaces has to be written out in the file, and after the build it checks that the build's Worker config matches what it wrote. `emdash-fleet provision` stops with the reason at a template whose `cloudflare.config.ts` it can't edit that way, and at one with a `wrangler.toml`, with two deployment configs, or with `env` sections in its Wrangler config.

The provider paces its requests against the Cloudflare API's limit of 1,200 requests per five minutes. It needs `@emdash-cms/fleet`, an optional peer dependency, and runs on the operator's machine or in CI, not in a Worker.

The token needs permission to manage Workers, D1, R2 and KV on the account, and Workers routes on each site's zone. The account needs a zone for each site's hostname. A project that binds a Vectorize index, an AI Search instance or namespace, a Hyperdrive configuration, a queue, an Analytics Engine dataset, an Agent Memory namespace, an Artifacts namespace or a Pipelines stream has to list that binding in the site's `sharedBindings`: the provider can't create those for each site, and stops instead of letting every site use the same one. It also stops at a project that defines a Workflow or consumes a queue: a Workflow's name is unique in the account and a queue has one consumer, so the sites can't share one, and the provider doesn't give each site its own. A D1 or R2 binding with a jurisdiction stops it too, unless the site shares that database or bucket, because the provider creates each site's database and buckets without one.
