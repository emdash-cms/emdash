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
  <a href="https://discord.gg/YY9vBaQRYt">Discord</a> &nbsp;·&nbsp;
  <a href="https://github.com/emdash-cms/emdash/discussions">Discussions</a>
</p>

# EmDash

A full-stack TypeScript CMS built on [Astro](https://astro.build/). EmDash takes the ideas that made WordPress dominant -- extensibility, admin UX, a plugin ecosystem -- and rebuilds them on serverless, type-safe foundations. Sandboxed plugins run in isolated Worker runtimes with declared capabilities, solving the fundamental security problem with WordPress's plugin architecture.

## Get Started

```bash
npm create emdash@latest
```

Or deploy directly to your Cloudflare account:

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/emdash-cms/templates/tree/main/blog-cloudflare)

EmDash runs on Cloudflare (D1 + R2 + Workers) or any Node.js server with SQLite. No PHP, no separate hosting tier -- just deploy your Astro site.

## Templates

EmDash ships with three starter templates:

<table>
<tr>
<td width="33%" valign="top">

<a href="assets/templates/blog/latest/">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/templates/blog/latest/homepage-dark-desktop.jpg">
  <img src="assets/templates/blog/latest/homepage-light-desktop.jpg" alt="Blog template" width="100%">
</picture>
</a>

### Blog

A classic blog with sidebar widgets, search, and RSS.

- Categories & tags
- Full-text search
- Comment-ready
- RSS feed
- Dark / light mode

</td>
<td width="33%" valign="top">

<a href="assets/templates/marketing/latest/">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/templates/marketing/latest/homepage-dark-desktop.jpg">
  <img src="assets/templates/marketing/latest/homepage-light-desktop.jpg" alt="Marketing template" width="100%">
</picture>
</a>

### Marketing

A photo-led landing page built from modular blocks.

- Hero with photo and CTAs
- Logo wall, features and stats
- Text and photo sections
- Pricing, FAQ and closing CTA
- Dark / light mode

</td>
<td width="33%" valign="top">

<a href="assets/templates/portfolio/latest/">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/templates/portfolio/latest/work-dark-desktop.jpg">
  <img src="assets/templates/portfolio/latest/work-light-desktop.jpg" alt="Portfolio template" width="100%">
</picture>
</a>

### Portfolio

A visual portfolio for showcasing creative work.

- Project grid
- Tag filtering
- Case study pages
- RSS feed
- Dark / light mode

</td>
</tr>
</table>

## Why EmDash?

**WordPress was built for a different era.** Running WordPress today means managing PHP alongside JavaScript, layering caches to get acceptable performance, and knowing that [96% of WordPress security vulnerabilities come from plugins](https://patchstack.com/whitepaper/state-of-wordpress-security-in-2024/). EmDash is what WordPress would look like if you started from scratch with today's tools.

### Sandboxed plugins

WordPress plugins have full access to the database, filesystem, and user data. A single vulnerable plugin can compromise the entire site. Sandboxed EmDash plugins run in isolated [Worker sandboxes](https://developers.cloudflare.com/workers/runtime-apis/bindings/worker-loader/) via Dynamic Worker Loaders on Cloudflare (or a `workerd` child process on Node.js), each with a declared capability manifest. A plugin that requests `content:read` and `email:send` can do exactly that and nothing else:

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

Sandboxed plugins can be published to the decentralized [plugin registry](https://plugins.emdashcms.com), built on AT Protocol. Releases live as signed records in each publisher's own account and install directly from the admin UI, where EmDash verifies checksums and declared permissions before running them. See the [plugin sandbox guide](https://docs.emdashcms.com/deployment/plugin-sandbox/) for platform setup (Dynamic Workers on Cloudflare require the Workers Paid plan). Trusted native plugins are also supported when a site needs build-time Astro or React integration.

### Structured content, not serialized HTML

WordPress stores rich text as HTML with metadata embedded in comments -- tying your content to its DOM representation. EmDash uses [Portable Text](https://www.portabletext.org/), a structured JSON format that decouples content from presentation. Your content can render as a web page, a mobile app, an email, or an API response without parsing HTML.

### Built for teams

EmDash ships with opt-in real-time collaborative editing (live cursors and merged edits), private editorial comments attached to entries, fields, or selected text, readable revision diffs, and a publishing calendar. The admin UI is translated into 35+ languages (including RTL), and EmDash powers the [Cloudflare Blog](https://blog.cloudflare.com/cloudflare-blog-uses-emdash/) in production.

### Built for agents

EmDash publishes [agent skills](https://docs.emdashcms.com/agent-skills) that teach coding assistants its APIs, a CLI that lets agents manage content and schema programmatically, and a built-in OAuth-scoped [MCP server](https://docs.emdashcms.com/reference/mcp-server/) so AI tools like Claude and ChatGPT can draft content, join editorial comment threads, and interact with your site directly.

### Runs anywhere

EmDash uses portable abstractions at every layer -- Kysely for SQL, S3 API for storage -- that work with SQLite, D1, Turso, PostgreSQL, R2, AWS S3, or local files. It runs best on Cloudflare, but it's not locked to it.

## How It Works

EmDash is an Astro integration. Add it to your config and you get a complete CMS: admin panel, REST API, authentication, media library, and plugin system.

```typescript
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

Content types are defined in the database, not in code. Administrators create and modify collections through the admin UI. Each collection gets a real SQL table with typed columns. Developers generate TypeScript types from the live schema:

```bash
npx emdash types
```

Query content using Astro's Live Collections -- no rebuilds, no separate API:

```astro
---
import { getEmDashCollection } from "emdash";
const { entries: posts } = await getEmDashCollection("posts");
---

{posts.map((post) => <article>{post.data.title}</article>)}
```

## Features

| Feature                   | Details                                                                                                                                                                                                                                                                                                                                                                                           |
| :------------------------ | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Content**               | Blog posts, pages, custom content types. Rich text editing via TipTap with Portable Text storage, video and isolated HTML blocks, dark/light image variants. Readable revision history, drafts, scheduled publishing with a publishing calendar, full-text search (FTS5), inline visual editing.                                                                                                  |
| **Collaboration & i18n**  | Opt-in real-time collaborative editing (`coEditing: true`), private editorial comments on entries, fields, or selected text (in the admin, visual editor, and MCP), multi-locale content, and an admin UI in 35+ languages with RTL support.                                                                                                                                                      |
| **Admin**                 | Full admin panel with visual schema builder, media library (drag-drop uploads via signed URLs and usage tracking), drag-to-nest navigation menus, taxonomies, widgets, customizable sidebars, built-in SMTP email, and a WordPress import wizard.                                                                                                                                                 |
| **Auth**                  | Passkey-first (WebAuthn) with OAuth (GitHub, Google, Microsoft, Atmosphere), Cloudflare Access, and magic link fallbacks. Role-based access control: Administrator, Editor, Author, Contributor, Subscriber.                                                                                                                                                                                      |
| **Plugins**               | Sandboxed plugins with capability manifests, lifecycle hooks, storage, settings, Block Kit admin UI, and API routes -- installable from the decentralized [plugin registry](https://plugins.emdashcms.com). Sandboxed execution on Cloudflare via Dynamic Worker Loaders, and on Node.js in a `workerd` child process. Trusted native plugins can also add React admin UI and custom block types. |
| **Agents**                | [Agent skills](https://github.com/emdash-cms/skills) for AI-assisted site, plugin, and theme development. CLI for programmatic site management. Built-in OAuth-scoped MCP server for direct AI tool integration.                                                                                                                                                                                  |
| **WordPress migration**   | Import posts, pages, media, menus, ACF fields, and Polylang translations from WXR exports, the WordPress REST API, or WordPress.com. Agent skills help port plugins and themes.                                                                                                                                                                                                                   |
| **Caching & performance** | Tag-based Astro route caching with automatic invalidation on publish and manual cache controls, optional KV or in-memory object cache, and automatic responsive image optimization.                                                                                                                                                                                                               |

## Portable Platforms

| Layer                     | Cloudflare                     | Also works with                                     |
| :------------------------ | :----------------------------- | :-------------------------------------------------- |
| **Database**              | D1, Hyperdrive (PostgreSQL)    | SQLite, Turso/libSQL, PostgreSQL                    |
| **Storage**               | R2                             | AWS S3, any S3-compatible service, local filesystem |
| **Sessions**              | KV                             | Redis, file-based                                   |
| **Caching**               | Workers Cache, KV object cache | In-memory, Astro route cache providers              |
| **Plugins**               | Worker isolates (sandboxed)    | `workerd` child process (sandboxed)                 |
| **Collaborative editing** | Durable Objects                | WebSocket rooms in Node.js                          |

## Status

EmDash is **stable** and ready for production. The core packages (`emdash`, `create-emdash`, and the `@emdash-cms` admin, auth, blocks, and Cloudflare packages) follow [semantic versioning](https://semver.org/): breaking changes ship only in major releases and are called out in the changelog. First-party plugins and plugin tooling are still on `0.x` and may change between minor releases.

We welcome contributions, feedback, plugins, themes, and ideas.

```bash
npm create emdash@latest
```

See the [documentation](https://docs.emdashcms.com/) for guides, API reference, and plugin development, or join the [Discord](https://discord.gg/YY9vBaQRYt).

## Development

This is a pnpm monorepo. To contribute:

```bash
git clone https://github.com/emdash-cms/emdash.git && cd emdash
pnpm install
pnpm build
```

Run the primary development demo (`demos/simple/`; Node.js + SQLite, no Cloudflare account needed):

```bash
pnpm --filter emdash-demo dev
```

Open the admin at [http://localhost:4321/\_emdash/admin](http://localhost:4321/_emdash/admin).

```bash
pnpm test          # run all tests
pnpm typecheck     # type check
pnpm lint:quick    # fast lint (< 1s)
pnpm format        # format with oxfmt
```

See [CONTRIBUTING.md](CONTRIBUTING.md) for the full contributor guide.

## Repository Structure

<pre>
<a href="packages">packages/</a>
├── <a href="packages/core">core/</a>                        Astro integration, runtime, APIs, CLI
├── <a href="packages/admin">admin/</a>                       Admin panel (React SPA)
├── <a href="packages/auth">auth/</a>                        Authentication library
├── <a href="packages/blocks">blocks/</a>                      Block Kit declarative plugin UI
├── <a href="packages/cloudflare">cloudflare/</a>                  Cloudflare adapters (D1, Hyperdrive, R2, KV, Worker Loader)
├── <a href="packages/workerd">workerd/</a>                     Node.js plugin sandbox (workerd)
├── <a href="packages/plugins">plugins/</a>                     First-party plugins (forms, embeds, audit-log, ai-search, etc.)
├── <a href="packages/plugin-cli">plugin-cli/</a>                  CLI to scaffold, build, and publish plugins
├── <a href="packages/create-emdash">create-emdash/</a>               npm create emdash scaffolding
└── <a href="packages/gutenberg-to-portable-text">gutenberg-to-portable-text/</a>  WordPress block converter

<a href="apps">apps/</a>                            Plugin registry services and directory site
<a href="templates">templates/</a>                       Starter templates (blog, marketing, portfolio, starter, blank)
<a href="demos">demos/</a>                           Development and example sites
<a href="docs">docs/</a>                            Documentation site (Starlight)
<a href="skills">skills/</a>                          Agent skills
<a href="e2e">e2e/</a>                             Playwright browser tests
</pre>
