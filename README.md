<p>
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/banner-dark.png">
  <img src="assets/banner-light.png" width="100%"
       alt="EmDash. The CMS for you and your agent. EmDash is the modern successor to WordPress: an open source, agent-native, full-stack CMS for Astro.">
</picture>
</p>

<p align="center">
  <a href="https://emdashcms.com">Website</a> &nbsp;·&nbsp;
  <a href="https://docs.emdashcms.com/">Documentation</a> &nbsp;·&nbsp;
  <a href="https://try.emdashcms.com">Playground</a> &nbsp;·&nbsp;
  <a href="https://plugins.emdashcms.com">Plugins</a> &nbsp;·&nbsp;
  <a href="https://github.com/emdash-cms/emdash/discussions">Discussions</a>
</p>

EmDash is a full-stack TypeScript CMS built on [Astro](https://astro.build/). It takes the ideas that made WordPress dominant (extensibility, admin UX, a plugin ecosystem) and rebuilds them on serverless, type-safe foundations. Plugins can run in isolated sandboxes, with access only to what they declare.

## Get started

```bash
npm create emdash@latest
```

Or deploy the blog template directly to your Cloudflare account:

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/emdash-cms/templates/tree/main/blog-cloudflare)

EmDash runs on Cloudflare (Workers, D1, and R2) or on any Node.js server with SQLite. The CMS deploys as part of your Astro site, with no PHP and no separate hosting tier. To build your first site step by step, follow the [getting started guide](https://docs.emdashcms.com/getting-started/).

## Templates

Start from a complete site. Every template has light and dark modes and comes in Cloudflare and Node.js versions.

<table>
<tr>
<td width="33%" valign="top">
<p><a href="assets/templates/blog/latest/">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/templates/blog/latest/homepage-dark-desktop.jpg">
  <img src="assets/templates/blog/latest/homepage-light-desktop.jpg" width="100%" alt="Blog template">
</picture>
</a></p>
<p><strong>Blog</strong><br>
A classic blog with categories, tags, sidebar widgets, comments, full-text search, and RSS.</p>
</td>
<td width="33%" valign="top">
<p><a href="assets/templates/marketing/latest/">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/templates/marketing/latest/homepage-dark-desktop.jpg">
  <img src="assets/templates/marketing/latest/homepage-light-desktop.jpg" width="100%" alt="Marketing template">
</picture>
</a></p>
<p><strong>Marketing</strong><br>
A photo-led landing page built from blocks: hero, logo wall, features, stats, pricing, and FAQ.</p>
</td>
<td width="33%" valign="top">
<p><a href="assets/templates/portfolio/latest/">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/templates/portfolio/latest/work-dark-desktop.jpg">
  <img src="assets/templates/portfolio/latest/work-light-desktop.jpg" width="100%" alt="Portfolio template">
</picture>
</a></p>
<p><strong>Portfolio</strong><br>
A visual portfolio with a project grid, case study pages, tag filtering, and RSS.</p>
</td>
</tr>
</table>

See [TEMPLATES.md](TEMPLATES.md) for the pages and features in each one. For a blank slate, `npm create emdash` also offers a minimal Starter template.

## Why EmDash?

WordPress was built for a different era. Running it today means managing PHP alongside JavaScript, layering caches to get acceptable performance, and knowing that [97% of new WordPress vulnerabilities in 2023 came from plugins](https://patchstack.com/whitepaper/state-of-wordpress-security-in-2024/). EmDash is what WordPress would look like if you started from scratch with today's tools.

### Sandboxed plugins

WordPress plugins have full access to the database, filesystem, and user data, so a single vulnerable plugin can compromise the entire site. A sandboxed EmDash plugin runs in its own isolate and declares the capabilities it needs in a manifest. This one asks to read content and send email, and can do nothing else:

```jsonc
// emdash-plugin.jsonc
{
	"slug": "notify-on-publish",
	"capabilities": ["content:read", "email:send"],
	// ...
}
```

```typescript
// src/plugin.ts
import type { SandboxedPlugin } from "emdash/plugin";

const plugin: SandboxedPlugin = {
	hooks: {
		"content:afterPublish": async (event, ctx) => {
			await ctx.email?.send({
				to: "editors@example.com",
				subject: "New post published",
				text: `${event.content.slug} is now live.`,
			});
		},
	},
};

export default plugin;
```

### Structured content

WordPress stores rich text as HTML with metadata embedded in comments, which ties your content to its DOM representation. EmDash uses [Portable Text](https://www.portabletext.org/), a structured JSON format that separates content from presentation. The same content can render as a web page, a mobile app, an email, or an API response without parsing HTML.

### Built for agents

- **[Agent skills](https://docs.emdashcms.com/agent-skills)** teach coding assistants how to build EmDash sites, plugins, and themes.
- The **[CLI](https://docs.emdashcms.com/reference/cli/)** lets agents manage content and schema from the command line.
- The built-in **[MCP server](https://docs.emdashcms.com/reference/mcp-server/)** lets AI tools like Claude and ChatGPT work with your site directly.

### Portable by design

EmDash runs best on Cloudflare, but it isn't locked to it. Every layer has an alternative:

| Layer    | Cloudflare      | Also works with                                     |
| :------- | :-------------- | :-------------------------------------------------- |
| Database | D1              | SQLite, Turso/libSQL, PostgreSQL                    |
| Storage  | R2              | AWS S3, any S3-compatible service, local filesystem |
| Sessions | KV              | Redis, file-based                                   |
| Plugins  | Worker isolates | `workerd` child process                             |

Sandboxed plugins on Cloudflare need the Workers Paid plan. The [plugin sandbox guide](https://docs.emdashcms.com/deployment/plugin-sandbox/) covers setup on both platforms.

## How it works

EmDash is an Astro integration. Add it to your config to get an admin panel, REST API, authentication, media library, and plugin system:

```js
// astro.config.mjs
import cloudflare from "@astrojs/cloudflare";
import react from "@astrojs/react";
import { d1, r2 } from "@emdash-cms/cloudflare";
import { defineConfig } from "astro/config";
import emdash from "emdash/astro";

export default defineConfig({
	output: "server",
	adapter: cloudflare(),
	integrations: [
		react(),
		emdash({
			database: d1({ binding: "DB" }),
			storage: r2({ binding: "MEDIA" }),
		}),
	],
});
```

Content types live in the database, so anyone with access can create and change collections in the admin panel without touching code. Each collection gets a real SQL table with typed columns. Generate TypeScript types from the live schema:

```bash
npx emdash types
```

Then query content with Astro's live collections. Published edits appear without a rebuild:

```astro
---
import { getEmDashCollection } from "emdash";
const { entries: posts } = await getEmDashCollection("posts");
---

{posts.map((post) => <article>{post.data.title}</article>)}
```

To add EmDash to a site you already have, follow the [existing project guide](https://docs.emdashcms.com/existing-project/).

## Features

| Area                    | What's included                                                                                                                                                                           |
| :---------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Content**             | Posts, pages, and custom content types. Rich text editing, revisions, drafts, scheduled publishing, full-text search, and inline visual editing.                                          |
| **Admin**               | Visual schema builder, media library with drag-and-drop uploads, navigation menus, taxonomies, and widgets.                                                                               |
| **Auth**                | Passkeys first, with OAuth and magic links as fallbacks. Role-based access for administrators, editors, authors, contributors, and subscribers.                                           |
| **Plugins**             | Lifecycle hooks, storage, settings, admin pages, dashboard widgets, and API routes. Trusted native plugins can also add React admin UI and custom block types.                            |
| **WordPress migration** | Import posts, pages, media, and taxonomies from WXR exports, the WordPress REST API, or WordPress.com. [Agent skills](https://github.com/emdash-cms/skills) help port plugins and themes. |

## Status

EmDash is **stable** and ready for production. The core packages (`emdash`, `create-emdash`, and the `@emdash-cms` admin, auth, blocks, and Cloudflare packages) follow [semantic versioning](https://semver.org/): breaking changes ship only in major releases and are called out in the changelog. First-party plugins and plugin tooling are still on `0.x` and may change between minor releases.

See the [roadmap](ROADMAP.md) for what's planned.

## Contributing

We welcome contributions, feedback, plugins, themes, and ideas. Read [CONTRIBUTING.md](CONTRIBUTING.md) before you open a pull request, and report vulnerabilities as described in [SECURITY.md](SECURITY.md).

This is a pnpm monorepo. Clone it, build it, and run the main demo, which uses Node.js and SQLite and needs no Cloudflare account:

```bash
git clone https://github.com/emdash-cms/emdash.git && cd emdash
pnpm install
pnpm build
pnpm --filter emdash-demo dev
```

Then open the admin at [localhost:4321/\_emdash/admin](http://localhost:4321/_emdash/admin).

Run these checks before you commit:

```bash
pnpm test          # run all tests
pnpm typecheck     # type check
pnpm lint:quick    # fast lint
pnpm format        # format the code
```

### Repository structure

| Path                                                                         | Contents                                                        |
| :--------------------------------------------------------------------------- | :-------------------------------------------------------------- |
| [`packages/core`](packages/core)                                             | The `emdash` package: Astro integration, runtime, APIs, and CLI |
| [`packages/admin`](packages/admin)                                           | Admin panel                                                     |
| [`packages/auth`](packages/auth)                                             | Authentication library                                          |
| [`packages/blocks`](packages/blocks)                                         | Declarative UI blocks for plugins                               |
| [`packages/cloudflare`](packages/cloudflare)                                 | Cloudflare adapters: D1, R2, and the Worker Loader sandbox      |
| [`packages/workerd`](packages/workerd)                                       | Plugin sandbox for Node.js                                      |
| [`packages/plugins`](packages/plugins)                                       | First-party plugins: forms, embeds, audit log, and more         |
| [`packages/create-emdash`](packages/create-emdash)                           | The `npm create emdash` scaffolder                              |
| [`packages/gutenberg-to-portable-text`](packages/gutenberg-to-portable-text) | WordPress block converter                                       |
| [`templates`](templates)                                                     | Starter templates                                               |
| [`demos`](demos)                                                             | Development and example sites                                   |
| [`docs`](docs)                                                               | Documentation site                                              |

## License

EmDash is open source under the [MIT License](LICENSE).
