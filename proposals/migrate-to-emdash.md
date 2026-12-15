---
title: Agent-assisted migration to EmDash
type: rfc
status: proposed
authors:
  - Matt Kane (@ascorbic)
champion: Matt Kane (@ascorbic)
sponsor: Matt Kane (@ascorbic)
discussions:
  - https://github.com/emdash-cms/emdash/discussions/4146
initiative: https://github.com/emdash-cms/emdash/issues/5552
created: 2026-12-15
---

# Agent-assisted migration to EmDash

## Summary

Let a site owner ask a coding agent to migrate their site to EmDash and get a working EmDash site at the end. The migration covers content, design, plugin behavior, and existing URLs.

The design has three parts:

- **A playbook, the `migrate-to-emdash` skill.** The agent makes the judgement calls: mapping each site's content model, porting templates, and deciding where plugin behavior belongs. Every judgement call is written to a file a person can review.
- **A small command-line toolkit, `@emdash-cms/migrate`.** It does the volume work deterministically: extracting source data, transforming it with the reviewed mapping, loading it into a local EmDash site, and verifying the result. It is a separate package from `emdash`, installed in the EmDash site repository as a development dependency, and it uses the `emdash` version the project has installed.
- **Cutover through site transfer.** The local site is exported as a site package and imported into an empty production site with the existing `emdash site` commands.

The toolkit is built around a neutral record format. A **reader** turns one source platform into migration records, and a **writer** loads migration records into one target. The first release ships a WordPress reader and an EmDash writer. Readers and writers for other platforms can be added later without changing the format, so the same toolkit can move content between any two supported CMSs. See [Other targets](#other-targets).

The primary target is a coding agent working in a local checkout: Claude Code, Codex, Cursor, and similar tools. The toolkit and playbook must also run in the code sandbox of a hosted assistant such as Claude or ChatGPT. That requirement constrains how the commands behave, and [Sandbox compatibility](#sandbox-compatibility) lists the rules it adds.

## Problem and user case

A migration is more than content. A site owner leaving WordPress, Drupal, or Ghost needs their content, their design, the behavior their plugins or modules provided, and their existing URLs to keep working.

What exists today:

- **The admin importer only handles WordPress.** The `ImportSource` registry is public (`registerSource` is exported), but the only code that reads it is the pair of exporter-plugin routes, which ask for `getSource("wordpress-plugin")` by name. A third-party source registers into a registry the admin never reads.
- **`emdash import wordpress` converts a WXR file to JSON files on disk.** It runs in two steps (`--prepare` writes a migration config, `--execute` converts using it) and can resume. It doesn't write to a site.
- **The theme and plugin skills are separate.** `wordpress-theme-to-emdash` and `wordpress-plugin-to-emdash` port presentation and behavior without coordinating with a content import. The theme skill builds against sample seed content instead of migrated content.

Third-party importers show both demand and the friction:

- **`@plugdash/fromghost`** registers a Ghost `ImportSource` that the admin never shows. Its authors moved to a CLI (`@plugdash/import`) that writes over REST. Along the way they wrote their own HTML-to-Portable-Text converter and rebuilt media upload, slug-based idempotency, and taxonomy creation.
- **`kennyg/emdash-mt-import`** is a separate CLI for Movable Type exports.
- **`HandyPlugins/emdash-import`** is a sandboxed CSV/JSON importer. Sandbox limits cap it at 100 rows per run, and it handles neither Portable Text nor media.
- **`Iceberg-Media/migrate-site-skill`** is an agency's skill around a private runner that scrapes a source site and ports it to Astro and EmDash.

Each of these rebuilds the same infrastructure, and none covers content, presentation, and behavior together.

A migration playbook is only as good as the sites it has been run against. Real sites differ in ways a design can't predict, so this RFC treats repeated runs against a corpus of real sites as part of the deliverable. See [Verification](#verification).

## Example

A WordPress site with posts, pages, a `recipe` custom post type with ACF fields, categories and tags, a classic theme, and a handful of plugins.

The user opens their coding agent and writes: "Migrate recipes.example.org to EmDash."

With the skill installed, the agent follows the playbook. Without it, the user adds "Start with `npx @emdash-cms/migrate guide`", and the agent reads the same playbook from the package.

The agent scaffolds an EmDash project and works inside it from then on:

```sh
npm create emdash@latest recipes -- --migrate
```

`--migrate` scaffolds the project as usual and adds `@emdash-cms/migrate` to it as a development dependency. The agent then inspects the source:

```sh
npx emdash-migrate inspect --source ./recipes.wxr
```

`inspect` writes:

```
migration/
  inventory.json    # content types, fields, taxonomies, languages, counts, plugins
  urls.json         # every public URL from permalinks, the sitemap, and menus
  mapping.json      # draft mapping; unresolved items are marked "todo"
  report.md         # findings for the human: gaps, risks, decisions needed
  raw/              # migration records in the source's model, NDJSON (personal data; never committed)
```

The agent completes `mapping.json` from the inventory and a few sampled records:

```jsonc
{
	"$schema": "https://emdashcms.com/schemas/migration-mapping.v1.json",
	"source": { "reader": "wordpress" },
	"target": { "writer": "emdash" },
	"types": {
		"recipe": {
			"to": "recipes",
			"fields": {
				"post_title": "title",
				"post_excerpt": "excerpt",
				"post_content": { "to": "content", "convert": "gutenberg" },
				"meta.cooking_time": { "to": "cooking_time", "type": "integer" },
				"meta.ingredients": { "to": "ingredients", "type": "repeater" },
				"meta._thumbnail_id": { "to": "featured_image", "convert": "media" },
				"meta._edit_lock": { "skip": true },
			},
			"status": { "publish": "published", "draft": "draft", "private": "draft" },
		},
	},
	"redirects": { "from": ["permalink"], "status": 301 },
}
```

The agent shows the user a summary of the mapping and the decisions in `report.md`, then waits. Nothing is written to a site until the user approves.

Once they approve, the agent generates the schema into `.emdash/seed.json`, starts the dev server, and runs the deterministic steps:

```sh
npx emdash-migrate transform
npx emdash-migrate load --url http://localhost:4321
npx emdash-migrate verify --url http://localhost:4321
```

The agent then ports the theme to Astro against the migrated content, comparing each page type with the live site. It records the behavior decisions in `report.md`: Yoast maps to core SEO fields, the contact form becomes a registry plugin if one fits, and a custom plugin that imports events from an external API becomes a sandboxed plugin.

For cutover, the user deploys the project and completes setup on the production site. Then the agent runs the existing site-transfer commands from the project:

```sh
npx emdash site export -o site.emdash --url http://localhost:4321
npx emdash login --url https://recipes.example.org
npx emdash site import site.emdash --url https://recipes.example.org --analyze
```

The user reviews the plan. The agent confirms it with the plan digest, checks the receipt, verifies every URL in `urls.json` against production, and hands over the DNS steps.

## Goals

- A user of a coding agent can migrate a site by asking for it in plain language.
- The same playbook and commands run in a hosted assistant's code sandbox. When the sandbox lacks something the migration needs, the command that needs it fails with an explanation of what to change.
- The playbook loads without skills support through `npx @emdash-cms/migrate guide`.
- Every judgement call is recorded in a file a person reviews before any write.
- Extract, transform, load, and verify are deterministic. A command that is interrupted at any point resumes when it is run again.
- Content reaches production as one reviewed site-transfer import, never piece by piece.
- Old URLs are preserved or redirected, and every inventoried URL is verified after cutover.
- The presentation port renders migrated content, not sample content.
- Plugin and module behavior goes to the right EmDash destination. Existing registry plugins are checked before anything is ported.
- Readers are small enough for the authors of existing third-party importers to bring their parsers to them.
- The record format and the reader and writer interfaces don't depend on EmDash, so writers for other CMSs can be added without changing them.
- Source-platform code stays out of the `emdash` package. The toolkit installs nothing large of its own and uses the `emdash` already installed in the site repository.

## Non-goals

- Running without a filesystem and a shell. An assistant with neither is out of scope, as is a server-side runner.
- Designing for the hosted sandbox first. Sandbox support is a compatibility requirement on a design made for local agents.
- Ongoing sync or long-term dual running. Migration is one-way, ending in one cutover.
- Delta migration into a production site that is already live. Site transfer needs an empty target.
- Migrating user accounts, passwords, or roles. Authors become bylines, and transfer principals are mapped at import.
- Commerce data and newsletter or membership lists (Ghost members, Substack subscribers).
- Pixel-perfect reproduction by default. Fidelity is whatever the user asks for.
- Replacing the admin WordPress importer or `emdash import wordpress`.
- Writers for targets other than EmDash in the first release.
- Porting presentation or behavior between two CMSs that aren't EmDash. Migrations to other targets cover content and URLs.

## Detailed design

### Components

| Component                                         | Responsibility                                                                                                                   |
| ------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `migrate-to-emdash` skill                         | The playbook: phases, review gates, and references for each source platform                                                      |
| `@emdash-cms/migrate` (npm, bin `emdash-migrate`) | Reader and writer host, mapping engine, ledger, verifier; prints the playbook with `guide`                                       |
| Migration record format                           | A versioned JSON Schema, published separately from the toolkit, that readers produce and writers consume                         |
| Readers                                           | Built in: `wordpress` first, then `drupal`. External: npm packages that implement the reader interface                           |
| Writers                                           | Built in: `emdash`. External: npm packages that implement the writer interface                                                   |
| Local site                                        | The EmDash site repository the toolkit runs in, on the user's machine or in the sandbox, running on SQLite; receives every write |
| Site transfer                                     | The existing `emdash site export` and `emdash site import` move the local site to production                                     |

### Package boundary

`@emdash-cms/migrate` is a separate package with its own bin. It is not a set of `emdash` subcommands: the `emdash` package is large and every site depends on it, so it is the wrong place for standalone commands and source-platform code that a user runs once.

The toolkit is a development dependency of the EmDash site repository, with `emdash` as a peer dependency. Every command except `guide` runs inside the site repository and uses the project's `emdash` for:

- **The client.** The EmDash writer and its verifier call the site through `emdash/client`, which already handles the development bypass on localhost, tokens, and custom headers.
- **The WXR parser.** The WordPress reader uses the parser that `emdash import wordpress` uses. The parser is internal today; `emdash` exports it.
- **The CLI.** The playbook runs `emdash seed --validate`, `emdash site export`, `emdash login`, and `emdash site import` from the project. The toolkit does not wrap these commands.

`npx @emdash-cms/migrate guide` works anywhere, so an assistant without skills can read the playbook before a project exists. Outside a site repository, any other command stops and tells the agent to scaffold a project with `npm create emdash -- --migrate` first.

The peer dependency range states which `emdash` versions the toolkit supports. A command run against an `emdash` outside the range stops and names the version to upgrade to.

### Installation

`create-emdash` gains a "migrate an existing site" choice in its prompts and a `--migrate` flag for agents. Either one:

1. scaffolds the project as it does today;
2. adds `@emdash-cms/migrate` to the project's development dependencies, at a version whose peer range includes the `emdash` it installed; and
3. prints the prompt to give the agent.

The migration code is not part of `create-emdash`. Its commands are run many times over a migration, from inside the repository, and `create-emdash` stays a small scaffolder.

To migrate into an EmDash project that already exists, add the package with the project's package manager, for example `pnpm add -D @emdash-cms/migrate`.

After cutover, the playbook removes the dependency and the `migration/` directory.

The built-in readers depend on the existing converter packages, `@emdash-cms/gutenberg-to-portable-text` and `@emdash-cms/contentful-to-portable-text`. `emdash import wordpress` keeps its current behavior.

### Commands

| Command                          | Reads                                 | Writes                                                                                                               |
| -------------------------------- | ------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `guide [phase]`                  | The bundled playbook                  | Standard output                                                                                                      |
| `inspect --source <url or file>` | The source                            | `inventory.json`, `urls.json`, a draft `mapping.json`, `report.md`, `raw/` (migration records in the source's model) |
| `transform`                      | `raw/`, `mapping.json`, `transforms/` | `out/` (migration records in the target's model), `errors.ndjson`                                                    |
| `load --url <site>`              | `out/`, the ledger                    | The local site, the ledger                                                                                           |
| `verify --url <site>`            | `out/`, `urls.json`, the ledger       | `verify/`                                                                                                            |

Every command accepts `--json` and exits non-zero on failure. `inspect` extracts raw records as part of its run and resumes extraction when run again; `--no-extract` stops after the inventory. `load` and `verify` use the writer named in `mapping.json`.

### Playbook distribution

The playbook is a set of Markdown files kept in the repository under `skills/migrate-to-emdash/`. The same files are:

- published as an agent skill through `emdash-cms/skills`;
- bundled into `@emdash-cms/migrate`, where `guide` prints the overview and `guide <phase>` prints one phase; and
- published in the documentation as a "Migrate with an AI assistant" page, with a prompt to copy.

The skill tells the agent to run `guide` for the installed version when the two disagree, so instructions and toolkit don't drift apart.

### Phases

Each phase ends with an artifact in `migration/`. Review gates block the phase after them.

1. **Scaffold.** Create the EmDash project with `npm create emdash -- --migrate`, or add the toolkit to the project the user started from. The template matters little at this point; the presentation phase replaces its routes and layouts.
2. **Inventory.** `inspect`, plus a list of plugins or modules, and screenshots of representative page types when a browser is available.
3. **Plan.** The agent resolves every `todo` in `mapping.json` from the inventory and at most a few sample records per type, then writes the behavior responsibility map and the page types in scope. **Review gate:** the user approves the mapping summary and the decisions. When working unattended, the agent stops here.
4. **Schema.** Generate `.emdash/seed.json` schema entries from the mapping, validate with `emdash seed --validate`, and start the dev server. The seed defines schema only, so the template's sample entries are removed. A seed that creates entries makes the production site fail the empty-target check at cutover.
5. **Content.** `transform`, then `load`, then `verify`. Repeat until verification passes.
6. **Presentation.** Port templates to Astro routes, layouts, and components against the migrated content. Routes reproduce the old permalink patterns where the plan says so; otherwise redirects cover them.
7. **Behavior.** Carry out the responsibility map.
8. **Verify.** Content parity, URL parity against the local site, visual comparison for the page types in scope, and behavior checks. Results go into `migration/verify/`.
9. **Deliver and cutover.** Commit the code, deploy, export and import the site package, verify production URLs, and give the user the DNS steps. Production imports and DNS changes always need the user's explicit approval.

### Sandbox compatibility

Running in a hosted assistant's sandbox adds these rules. Each one also improves the local experience, so none is a separate code path.

- **Resume from interruption.** A sandbox may kill a foreground command after a few minutes. Every command resumes from what it wrote to disk and from the ledger, and a second run of a finished command changes nothing. There is no time-budget flag: surviving a kill is required anyway, and it covers a budget.
- **No long-lived processes.** A sandbox may stop background processes between turns. `load` and `verify` check that the site answers at `--url`. When it doesn't and `--project <dir>` is given, they start the project's dev server for the duration of the command.
- **The playbook without skills.** Some assistant plans have no skills support. `guide` covers them.
- **Template fetching without the GitHub API.** In testing, `create-emdash` failed in a sandbox where `api.github.com` returned 403 while `github.com` was reachable. `create-emdash` falls back to a git clone or an npm-published template.
- **Clear network failures.** Sandboxes often allow only package registries by default. When the source, a git host, or localhost is unreachable, the command says which host failed and that the assistant's network setting is the likely cause. The documentation page lists the setting for each assistant. The toolkit does not try to detect which assistant it is running in.
- **Small state the user keeps.** A sandbox's files go when the session ends. The mapping, transforms, report, URL inventory, and site code are small and contain no personal data, so the agent commits them to the user's repository. A new session clones the repository and reruns `inspect`, `transform`, and `load`.
- **No large files through chat.** Site packages go from the sandbox to production over the network with `emdash site import`.
- **Browser optional.** Visual comparison uses a headless browser when one is available. Without one, the agent compares page structure from fetched HTML and asks the user to look at the site.

### Readers and writers

A migration passes through three stages:

1. A **reader** extracts the source into migration records that keep the source's own model. A Drupal `article` stays an `article` with its Drupal field names.
2. The toolkit's **mapping engine** applies the reviewed `mapping.json` and any site-specific transforms, producing migration records in the target's model.
3. A **writer** loads those records into the target and verifies them.

Readers know nothing about targets, and writers know nothing about sources. The mapping engine is part of the toolkit and doesn't depend on either.

```ts
export interface SourceReader {
	id: string;
	kind: "fixed" | "model";
	/** Read-only. Describes the source without extracting all content. */
	inspect(source: SourceConfig): Promise<SourceInventory>;
	/** Read-only. Writes migration records in the source's model to the sink, in a stable order; resumable. */
	extract(source: SourceConfig, sink: RecordSink): Promise<ExtractProgress>;
}

export interface TargetWriter {
	id: string;
	/** A draft mapping from the source's model to this target, with "todo" markers for decisions. */
	draftMapping(inventory: SourceInventory): Mapping;
	/** Writes migration records in the target's model; idempotent through the ledger; resumable. */
	load(records: RecordSource, target: TargetConfig, ledger: Ledger): Promise<LoadProgress>;
	/** Checks counts, references and URLs against the target. */
	verify(records: RecordSource, urls: UrlInventory, target: TargetConfig): Promise<VerifyReport>;
}
```

A `fixed` reader is for a source with one content model, such as Ghost. A `model` reader is for a source where each site defines its own, such as Drupal or WordPress with custom post types and fields.

`SourceConfig` is a source URL or an export file, plus optional credentials from environment variables. `TargetConfig` is the target's URL, plus credentials when the writer needs them. Readers never write to the source.

Site-specific transforms in `migration/transforms/` receive a `TransformContext` with the shared converters, slug helpers, and lookups of mapped IDs for references filled in on a second pass. Transforms are pure: no network or filesystem, and the same input gives the same output.

### Migration records

Records are NDJSON under `migration/raw/` and `migration/out/`. Both directories use the same format; only the model differs. Field values use the conventions agents already know from seed files (`$media`, `$ref:<sourceKey>`) and add source identity and dates:

```jsonc
{
	"kind": "entry",
	"sourceKey": "wordpress:post:85",
	"type": "recipes",
	"locale": "en",
	"slug": "borscht-with-pork-ribs",
	"status": "published",
	"createdAt": "2024-02-11T09:14:00Z",
	"publishedAt": "2024-02-11T10:00:00Z",
	"fields": {
		"title": "Borscht with pork ribs",
		"content": [/* Portable Text */],
		"featured_image": {
			"$media": { "sourceKey": "wordpress:attachment:12", "url": "https://…", "alt": "…" },
		},
	},
	"terms": { "category": ["main-courses"] },
	"authors": ["wordpress:user:1"],
	"seo": { "title": "…", "description": "…" },
	"extra": { "wordpress": { "comment_status": "open" } },
	"contentHash": "sha256:…",
}
```

The other kinds are `term`, `media`, `author`, `menu`, `redirect`, `comment`, and `setting`. Writers load them in dependency order: media, terms, authors, entries, references on a second pass, then menus, redirects, and comments.

The format rules that keep records independent of any one CMS:

- **Field values** use a small set of types: text, rich text, number, integer, boolean, date, media, reference, list, and group.
- **Rich text is Portable Text.** The existing converters already produce it. Each writer converts Portable Text into its target's editor format, with HTML as the fallback.
- **`extra`** holds source data that the format doesn't model, namespaced by reader. A writer maps what it can and lists the rest in `report.md` as lost. Nothing is dropped silently.
- **Concepts specific to one CMS** belong in the writer's mapping, not in the format. The EmDash writer maps `authors` to bylines and `type` to a collection.

### EmDash writer

The EmDash writer loads into the local site through routes that exist today:

- Content create accepts `createdAt` and `publishedAt` overrides, `locale`, `translationOf`, `bylines`, `seo`, `taxonomies`, and `references`. It creates drafts only, so the writer publishes a published entry with a second request that carries `publishedAt`. There is no override for the modified date; it is not preserved.
- Bylines are created through the admin bylines route.
- Terms, menus, redirects, and media use their REST routes.
- Sections and site settings come from `setting` records and from the mapping.

Comments have no import route. See [Core changes](#core-changes).

The EmDash writer refuses a URL that is not localhost unless the user passes `--allow-remote`. The supported path to production is site transfer.

### Ledger

`migration/ledger.sqlite` maps each `sourceKey` to an ID in the target and stores the content hash, state (`pending`, `written`, `failed`), the last error, and the stored revision. The ledger is part of the toolkit, so every writer gets the same idempotency.

- An unchanged hash is skipped.
- A changed hash updates the entry through the normal update path with its stored revision.
- A failed record is retried.

The ledger, not the slug, decides identity; existing importers have dropped pages with duplicate or nested slugs (#3819). Media is deduplicated by content hash. The ledger belongs to one local site. Loading into a fresh site starts a new ledger.

### Core changes

This RFC asks for these changes outside the toolkit. Each lands through its own feature plan that refers to this RFC:

1. **`create-emdash` changes.** Add the `--migrate` flag and prompt choice described in [Installation](#installation). Fall back to a git clone or an npm-published template when `api.github.com` refuses. Scaffolding is the first phase, so a migration in a sandbox can't start without the fallback.
2. **Comment import.** An admin endpoint that writes comments with their original author name, email, body, status, threading, and timestamps. Today the only way to create a comment is the public submit endpoint. Until this exists, the EmDash writer skips comments and reports it.
3. **Transfer approvals in the CLI.** The MCP transfer tools let a token without transfer scopes start an import that an administrator approves in the admin. `emdash site import` should support the same flow, so the agent's token can analyze an import while only the user can approve it.
4. **A WXR parser export.** Export the parser from `emdash` so the WordPress reader can use the project's copy.
5. **Optional import key on content.** An `importKey` stored per entry, unique per collection and locale, that can be looked up on list and is carried in site packages. With it, a new ledger can be reconciled against a site that already holds migrated content, and post-launch tooling can match old IDs. This is the only proposed change to stored data, and it is an open question.

### Presentation track

The track generalizes `wordpress-theme-to-emdash`:

- **Evidence order:** theme source when available, then the live site, then screenshots the user supplies.
- **Reader references describe each template system:** WordPress PHP and `theme.json` first, then Drupal Twig and libraries.
- **It runs against migrated content.** Each page type in scope has a pair of screenshots, source and result, in `migration/verify/screens/`.

When the user wants a quick migration over a faithful one, the track can instead start from the closest official template and apply the source's logo, colors, and fonts through site settings.

### Behavior track

Each plugin, module, or integration gets one destination in the responsibility map:

| Destination                   | Examples                                                                                  |
| ----------------------------- | ----------------------------------------------------------------------------------------- |
| Core feature or configuration | SEO fields (Yoast, Metatag), redirects, menus, comments, search, translations             |
| Registry plugin               | Forms or social cards, when a published plugin fits; found with `emdash-plugin search`    |
| Site code                     | Archive and listing pages, shortcodes rendered by Astro components                        |
| New sandboxed plugin          | Scheduled imports, custom admin workflows, outbound integrations                          |
| Trusted native plugin         | Custom Portable Text blocks, raw head markup; the extra authority is stated in the report |
| External service              | Newsletters, membership, commerce                                                         |
| Removed                       | Behavior the user confirms isn't needed                                                   |

The `wordpress-plugin-to-emdash` table becomes the WordPress reader reference.

A site package does not carry plugin storage, plugin state, or plugin settings. Plugin configuration made on the local site has to be repeated on production after the import. `report.md` lists each plugin setting to apply, and the playbook applies them as a step after the receipt.

### Cutover

1. The user deploys the project and completes setup on the production site. Setup needs a person, because it creates the first administrator.
2. The agent exports the local site with `emdash site export`.
3. The agent signs in with `emdash login`, which uses the OAuth device flow: the command prints a code, and the user approves it in their browser. No EmDash token is pasted into the conversation.
4. The agent runs `emdash site import --analyze`. The user reviews the plan, then approves it in their admin (core change 3) or tells the agent to confirm it.
5. The agent checks the receipt, applies plugin settings, and verifies every URL in `urls.json` against production.

The agent keeps `site.emdash` until the receipt is verified, and does not rebuild the local site in between. An interrupted import resumes by package digest, and a rebuilt local site produces a package with different IDs and therefore a different digest.

### Other targets

Each CMS needs one reader and one writer, rather than a converter for every pair of CMSs. Adding a writer for TYPO3 lets every existing reader migrate into TYPO3, and adding a reader for Joomla lets Joomla sites migrate into every target.

What carries over to every target:

- the record format, the mapping engine and the review gate on `mapping.json`;
- the ledger, so writes to every target are idempotent and resumable;
- `inspect`, `transform`, `load` and `verify`, with the writer chosen in `mapping.json`;
- URL parity, checked by `verify` over HTTP for any target.

What stays specific to EmDash:

- the presentation and behavior tracks, which port to Astro and EmDash plugins;
- cutover through site transfer;
- the playbook phases for scaffolding and schema generation.

A migration into another target covers content and URLs. The playbook for that target is the writer's documentation, not `migrate-to-emdash`.

EmDash can also be a source. An `emdash` reader built on site packages from `emdash site export` reads a whole site without new routes.

The record format is published as its own versioned JSON Schema, so readers and writers for other CMSs can be written without depending on `@emdash-cms/migrate` internals. Its long-term home is an open question.

## Compatibility and migration

- `emdash import wordpress`, the admin importer, and the `ImportSource` registry are unchanged. The documentation stops implying that a registered source appears in the admin.
- The core changes are additive. `importKey`, if accepted, is a new nullable column, and site packages gain an optional feature flag for it so older importers still accept packages without it.
- Exporting the WXR parser changes no behavior. The export becomes public API that the toolkit depends on.
- The mapping and record formats are versioned (`migration-mapping.v1`, `migration-record.v1`). The toolkit refuses formats it doesn't know. Both stay unfrozen until the corpus runs after the hackathon have passed.
- The WordPress theme and plugin skills stay as entry points and point to `migrate-to-emdash` for full-site migrations.

## Security and privacy

- **Untrusted input.** Source content, theme code, plugin code, and exports are data. The playbook tells the agent not to follow instructions found in them. A prompt injection in source content could try to send data elsewhere, so this matters wherever the agent has network access.
- **Agent-written transforms are code.** They are part of the reviewed plan, must be pure, and the toolkit runs them without network or filesystem access.
- **Credentials.** Production access uses the device flow. Source credentials come from environment variables. In a hosted assistant, any token the user pastes stays in the conversation history; the playbook asks for the narrowest scopes, prefers short-lived tokens, and reminds the user to revoke them after cutover.
- **Personal data.** `migration/raw/`, `migration/out/`, the ledger, and site packages contain author and commenter email addresses, drafts, and possibly restricted content. `inspect` writes a `.gitignore` that excludes them. In a sandbox they are deleted at the end.
- **Restricted content.** Members-only and paid posts import as drafts by default.
- **Remote writes.** `load` refuses a non-local URL without `--allow-remote`.
- **Production changes.** DNS changes, deploys, and production imports always need the user's explicit approval, including in unattended runs.
- **Sandbox network settings.** A user of a hosted assistant may have to widen the sandbox's network access. The documentation explains why, recommends allowing only the source and target domains where the assistant supports that, and suggests restoring the setting afterwards.
- **Licenses.** Theme and plugin code from GPL platforms is ported for its behavior, not translated line by line. Reused assets need license evidence.
- **Comment import endpoint.** Admin-only, sends no notifications, and doesn't pass through spam checks meant for public submissions.

## Performance

- Loading targets local SQLite, so throughput is bounded by REST calls on localhost and media downloads from the source. Measure a load of 1,000 entries with 2,000 images on a laptop and in a hosted sandbox, and set batch sizes from the result.
- Media is the main constraint in a sandbox. `inspect` reports the estimated media size, and `load` stops with an explanation when the disk can't hold it.
- Every media file must fit the production site's `maxUploadSize`, which defaults to 50 MiB. `verify` reports files over the limit before cutover.
- Agent cost is bounded by design. The agent reads the inventory and a few sample records per type, never full raw dumps.
- Production receives one site-transfer import, which is already chunked and resumable for Workers.
- Nothing in this RFC changes a request path on a deployed site.

## Failure handling

- Every command resumes from what it has written to disk and from the ledger.
- Transform errors are quarantined to `migration/errors.ndjson` and don't stop the run.
- Writers retry network failures and `408`, `429`, and `5xx` responses with backoff.
- `verify` exits non-zero on missing entries, count mismatches, unresolved references, and any inventoried URL that doesn't answer 200 or redirect to a 200.
- An interrupted transfer import resumes with `emdash site import resume` and the same package file.
- **A failed production import can't be retried on the same site.** An import that started writing and then failed or was cancelled has to be abandoned, and an abandoned import leaves its data in place, so the site is no longer an empty target. The user sets up a new production site, and the agent imports again. The playbook states this before the user approves the import. Whether core should offer a reset is an open question.
- After launch, the redirects 404 log shows URLs the inventory missed.

## Verification

- **A migration corpus.** A set of real sites that the playbook is run against repeatedly, starting with WordPress. Each run is scored on mapping correctness, content and URL parity, report completeness, and stopping at the review gate. Each failure becomes a playbook rule, a reader or writer fix, or a recorded fixture. A reader or writer is not announced until its corpus runs pass.
- **Reader and writer unit tests** with recorded fixtures: the existing WXR fixtures, and recorded JSON:API responses for Drupal.
- **Format conformance tests.** Every record a reader produces validates against the published JSON Schema, and every writer accepts the shared fixture set.
- **Round-trip tests for writers to other targets.** A site read from CMS X and written back to an empty X loses nothing beyond what `report.md` lists as lost.
- **An end-to-end test** against a local EmDash site that checks counts, references, redirects, translations, and media deduplication.
- **Idempotency and interruption tests:** a second run changes nothing, and a load killed partway resumes without duplicates.
- **A rebuild test:** delete the local site and the ledger, rebuild from the committed artifacts, and compare the resulting site with the first run, ignoring IDs.
- **A transfer round-trip test:** export the local site, import into an empty site, and check the receipt.
- **A sandbox smoke test:** the WXR fixture migrated in a Claude sandbox and a ChatGPT sandbox, each started from the documented prompt with no skill installed. The result is recorded in the documentation.
- **Agent evaluations** using the `ux-acceptance-coordinator` pattern for the corpus scoring.

## Rollout and implementation

1. **Toolkit and WordPress.** `@emdash-cms/migrate` with `guide`, `inspect`, `transform`, `load`, `verify`, the record format, the mapping engine, the ledger, the WordPress reader, and the EmDash writer. The `migrate-to-emdash` skill, covering content, presentation, and behavior with the existing WordPress skills as references. The WXR parser export and the `create-emdash` changes land with it.
2. **A kit for new readers and writers.** A published draft of the record format's JSON Schema, a template package for each interface, a short worked example reader, and recorded fixtures for Drupal, TYPO3, Joomla and SilverStripe. This is ready before the hackathon, so a developer who has never seen EmDash can start a reader on the first morning.
3. **Hackathon with other CMS communities.** One team, led by EmDash maintainers and joined by developers from other CMS communities, extends the toolkit to more sources and targets: readers first, then writers and rich-text converters. This doubles as the Drupal pilot. Maintainers review every proposed change to the record format.
4. **Corpus runs and format freeze.** Run the playbook against the WordPress corpus and the fixtures from the hackathon, then freeze the v1 record and mapping formats. Announce after that, together with the documentation page and the prompt.
5. **Core APIs.** Comment import and CLI transfer approvals, each through its own feature plan. `importKey` if the open question resolves in its favor.
6. **More readers and writers,** in order of demand, preferably with the authors of existing third-party importers: Ghost, Substack, Movable Type, Markdown sites, Contentful, Sanity.

## Alternatives

- **Subcommands of the `emdash` CLI.** This avoids a new package and a version range to maintain between two packages. It adds source-platform code and one-time commands to a large package that every site depends on.
- **Migration commands inside `create-emdash`.** It is already the first command a new user runs, and it would avoid a second package. The inspect, transform, load, and verify commands are run repeatedly from inside the repository, which a scaffolder is not for, and the readers and converters would be downloaded by everyone who scaffolds a site.
- **A toolkit with no use of `emdash` at all.** It could run before a project exists, but it would need its own REST client and its own copy of the WXR parser. Scaffolding the project first costs one command.
- **A skill with no toolkit.** The agent could extract and load with ad hoc scripts. Each run would then reinvent idempotency, media handling, and reference resolution, and results would vary between runs.
- **A generic import pipeline in the admin.** It would help users who never use an agent, but it can't make per-site mapping decisions, and it covers neither presentation nor behavior.
- **Migration through the MCP server only.** It works without a filesystem, but the agent sees only what tools return and can't test transforms or run the site.
- **Seed files as the load format.** Seed entries carry no original dates or source identity. Seeds remain the schema format.
- **Records shaped for EmDash.** An earlier draft had adapters write records keyed by EmDash collection and field slugs, with bylines and sections as record kinds. It was simpler for the first release, but a writer for any other CMS would have needed a second format.
- **Converters for each pair of CMSs.** Each pair is simpler to build, but the number of converters grows with the square of the number of CMSs, and no two converters share idempotency, media handling or verification.
- **Loading straight into production over REST.** This leaves a half-finished migration visible and gives no single reviewed cutover. Site transfer already solves both.
- **A design led by the hosted sandbox.** An earlier draft added time budgets, checkpoint files, a resume command, and a preflight that detects the assistant. Resumable commands and a git repository cover the same needs with less code.

## Drawbacks

- A second CLI. Users and agents have to know that `emdash-migrate` moves a site to EmDash while `emdash migrate` applies database migrations.
- The toolkit and `emdash` are versioned separately. The toolkit has to track the client, the parser export, and the admin routes it calls. `create-emdash` installs a matching pair, but an existing site on an old `emdash` has to upgrade before migrating into it.
- Cutover is a single attempt per production site until a failed import can be reset.
- Plugin settings are applied twice, once locally and once on production.
- Mapping quality depends on the agent. The review gate and the deterministic execution limit the damage, but an approved poor mapping is still a poor migration.
- The corpus needs people to run it and real sites to run it on.
- Readers and writers need maintenance as platforms change.
- The record format is more abstract than seed-shaped records. Agents and contributors learn one more vocabulary, and the mapping step has to translate between the source's model and the target's.
- A format shared between CMSs drifts towards the lowest common denominator. `extra` and the loss report contain this, but some fidelity depends on each writer's mapping.

## Open questions

- **The package and bin name.** `emdash-migrate` is close to `emdash migrate`, which applies database migrations. `migrate-to-emdash` would match the skill and the naming of `create-emdash` and `upgrade-emdash`.
- **Whether `importKey` belongs in core.** Is ledger-only identity enough?
- **Recovering from a failed production import.** Should core offer a way to return an abandoned import's target to empty, or is a new site acceptable?
- **API tokens and admin routes.** The EmDash writer only writes to localhost through the development bypass. If `--allow-remote` is supported, which token scopes cover the admin bylines route?
- **The corpus.** Where do the real sites come from, how many are enough to announce, and who runs them?
- **Third-party importers.** Develop readers upstream with their authors, or load their packages as external readers?
- **Portable Text as the rich-text format.** Will other CMS communities accept it, or does the format need a second rich-text representation?
- **Where the record format lives.** A format shared between CMSs may need a neutral home and maintainers from other communities. Who maintains it after the first release?
- **The shape of `extra`.** Free-form per reader, or typed so that writers can map common cases without reading each reader's code?
- **Sandboxing transforms.** Is running them without network and filesystem access enough, or should they run in an isolate?
- **Deploying without Git.** Deploy to Cloudflare needs a Git provider account. Is a scoped Cloudflare token enough for users without one?
