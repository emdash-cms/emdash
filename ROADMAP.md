# EmDash roadmap

The roadmap describes project-led work that EmDash has chosen to prioritise and coordinate. It is not a backlog of every request or accepted design, and it is not a gate for contributor-led work.

Roadmap items have no delivery dates or release commitments unless their tracking issue states one.

## 2027 direction

By the end of 2027, EmDash is a CMS teams pick for any kind of site, and the obvious choice when people and agents run a site together. Hosting providers can offer EmDash to thousands of customers from one deployment, with Workers for Platforms showing how. Content teams draft, review and publish inside EmDash and trust what goes live. Developers can model complex sites without workarounds, and WordPress sites move over without losing content, links or traffic. Publishers can get found, grow an audience and earn from their work, backed by a plugin ecosystem where third parties can build, sell and maintain real products. Teams can also use EmDash to build internal tools they would otherwise buy as SaaS. Every change, whether made by a person or an agent, is safe and attributed.

## Principles

- **Agents can do what people can.** Anything someone can do in the admin, an agent can do over MCP, with every action attributed to the actor. Agent edits can wait for human approval. Every initiative ships with its MCP tools.
- **Core if most sites need it.** A feature goes in core when most sites will need it, as with SEO and i18n. Anything else belongs in a plugin.
- **A block editor, not a page builder.** Editing blocks on the page is in scope. A freeform canvas or layout editor is not.
- **Cross-platform by default.** Core features work on every supported platform: Cloudflare Workers and Node.js, each supported database, and each storage backend. Platform-specific code lives in adapters or separate packages, such as `@emdash-cms/cloudflare`.

## Themes

A theme describes an outcome for a named audience. Every initiative belongs to one theme. Each theme has a tracking issue with its audience, outcome, benefit to site owners, measures of progress, non-goals, and theme lead. The theme lead is a Project Team member who keeps the brief current and the theme's initiatives coherent. Like area ownership, the role routes work and adds no veto or extra authority.

### Run many sites as easily as one

One team can run many EmDash sites without the work growing with each site. An agency or team updates, checks and maintains dozens of separate sites together from one command line. A platform provisions, brands and updates thousands of isolated sites from one deployment without forking core or patching around process-wide state. Either way, each site stays secure and up to date without its owner touching it.

Features work for every host, and Workers for Platforms is the reference deployment. Tenancy and any fleet control plane live outside core; core provides the hooks and APIs a host builds them on.

### The whole editorial workflow happens in EmDash

A content team can draft, review, approve, translate, schedule and publish in EmDash. Nobody drafts in Google Docs and pastes it in at the end, and nobody reviews copy in GitHub pull requests. People and agents can each take any step: an agent can draft, suggest edits or translate, and a person accepts. Custom roles decide who can do what, and every change records who made it.

### The whole site lives in EmDash

Everything an editor would want to change on a marketing or editorial site lives in EmDash, not in templates: page sections and nested blocks, singletons for the homepage and settings, a page tree, grouped fields and references. Developers model it once. After that, changing the homepage or adding a landing page is an edit in the admin or over MCP, not a pull request.

### Switching from another CMS is easy

A site from another CMS can move to EmDash and keep working: its content, media, redirects, SEO, and the jobs its plugins did. A typical blog or brochure site needs no developer. WordPress comes first, and the agent-assisted migration toolkit lets other CMSs follow the same path.

### Grow and earn from your audience

A publisher can get found (SEO, feeds, agents), build an audience (members, comments, newsletters), and get paid (paywall, x402), using first-party or registry plugins.

### A plugin ecosystem people can build a business on

A third party can build, publish, sell, distribute and maintain a plugin that does real work, such as owning collections, extending the editor or running background jobs, and site owners can trust what they install.

### Build your own tools on EmDash

A team can build an internal tool on EmDash, such as a wiki, knowledge base, directory or intranet, instead of buying SaaS. It's made from a template, some plugins and a small set of core primitives, and people and agents read and write it on equal terms.

### Foundations

Foundations has a standing share of capacity instead of competing with themes: logged-out performance, security, dialect parity, deprecations, CI, and consistency across the admin and codebase.

## Planning horizons

- **Now:** actively being advanced.
- **Next:** intended within roughly the next six months.
- **Later:** an aim for roughly six to twelve months from now.
- **Unscheduled:** project-led work with no target window.

These horizons are planning signals, not release promises. Use exact dates or target releases only when delivery is sufficiently certain.

## Initiative stages

Each project-led initiative has a separate stage:

- **Discovery:** the project has selected a problem but has not chosen a solution.
- **Design:** a feature plan or RFC is being developed.
- **Ready:** the design is accepted and implementation can start.
- **Building:** implementation is active.
- **Paused:** the project is not currently advancing the initiative.
- **Shipped:** the intended outcome has landed.

An initiative can enter the roadmap during Discovery. Its tracking issue links research, Discussions, prototypes, design pull requests, and implementation pull requests as they become available.

## Tracking project-led work

Roadmap work is tracked in GitHub:

- **Theme issues** use the [Roadmap theme](https://github.com/emdash-cms/emdash/issues/new?template=roadmap_theme.yml) form and have the Theme issue type.
- **Initiative issues** use the [Roadmap initiative](https://github.com/emdash-cms/emdash/issues/new?template=roadmap_initiative.yml) form, have the Initiative issue type, and are sub-issues of their theme issue.
- **Theme labels** (`theme/…`) go on the theme issue, its initiatives, and every issue and pull request that does their work. A pull request that says `Part of #N`, where `#N` is an initiative, gets that initiative's theme label automatically when it is opened or pushed to.
- **The EmDash Roadmap project** lists every initiative with its theme, horizon, stage, champion, and sponsor. The project, not the issue body, holds the current horizon and stage. The stage is in the project's Status field, because GitHub doesn't allow that field to be renamed.
- **The EmDash Kanban project** is the delivery board for issues and pull requests that belong to Now initiatives. Open issues and pull requests with a theme label are added automatically; theme and initiative issues are not. Its Status field tracks each item and its Waiting on field names who acts next.

An initiative's tracking issue records:

- the intended outcome;
- why the project is prioritising it;
- its champion and Maintainer sponsor;
- its next step; and
- links to related Discussions, accepted designs, issues, and implementation pull requests.

One initiative can produce several designs and implementation pull requests. Now and Next items require an active champion, a Maintainer sponsor, and a defined next step.

The Project Lead decides roadmap placement, including each initiative's horizon, after public reasoning and consultation. The initiative's champion keeps its stage current. Review the roadmap every few months and whenever priorities materially change.

## From idea to shipped

Most initiatives start as an Ideas Discussion, become a design pull request, and land in one or more implementation pull requests. The initiative issue stays the same throughout. The project sets the stage to Discovery when an initiative is added and to Shipped when it is closed. The champion sets every stage in between.

| When                                 | Do this                                                                                                                          | Stage     |
| ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------- | --------- |
| The project decides to drive an Idea | File an initiative issue, add it as a sub-issue of its theme, apply the theme label, and link the Discussion under Related work. | Discovery |
| A design pull request opens          | Set `initiative` in the proposal's front matter, write `Part of #N` in the pull request, and link it from the initiative.        | Design    |
| The design pull request merges       | Set the stage to Ready. The design pull request has already added its row to the proposals index.                                | Ready     |
| Implementation starts                | Write `Part of #N` in each implementation pull request, where `#N` is the initiative.                                            | Building  |
| The intended outcome has landed      | Close the initiative.                                                                                                            | Shipped   |

The [proposal process](proposals/README.md#linked-ideas-discussions) comments on the linked Ideas Discussion at each step and closes it when the proposal is implemented. It also comments on the linked initiative when the design pull request opens, when the proposal is accepted, and when it is implemented, saying which stage to set or whether to close the initiative.

Never use a closing keyword such as `Closes #N` for an initiative. GitHub would close the initiative when the first of its pull requests merges, and PR checks report it as an error. When an initiative needs several implementation pull requests, create a Task sub-issue under the initiative for each piece and have each pull request close its own task.

An initiative can need more than one design, so it is Shipped when its outcome has landed, not when its first proposal is implemented. If implementation exposes a design flaw, the initiative returns to Design until the amending design pull request merges.

## Contributor-led work

Accepting a design permits implementation. It does not make the work a project priority or promise it for a release.

A contributor who proposes and intends to implement an accepted design can proceed without roadmap placement. An accepted design without an implementer remains in the [proposals index](proposals/README.md) and enters the roadmap only if the project later decides to drive the work.

## Next major release

Deprecated behavior and APIs stay supported through 1.x and are removed in the next major release. The [deprecations tracking issue](https://github.com/emdash-cms/emdash/issues/3917) lists them. Removing them needs an RFC before the next major.
