# @emdash-cms/fleet

Run many EmDash sites from one site list. Each site stays an ordinary EmDash site with its own deployment, database, media storage and users. `fleet.config.ts` names every site, and the `emdash-fleet` command reads it.

`list` and `status` read the fleet. `provision` creates a site on the platform the config names, `reconcile` finishes a run that stopped, and `adopt` checks the entry of a site that already exists. `update` opens an update pull request in the repository of each site that has its own. [Run Many Sites with emdash-fleet](https://docs.emdashcms.com/deployment/fleet/) walks through creating a site on Cloudflare.

## Requirements

Node.js 22.18 or later. The command loads `fleet.config.ts` with Node.js's built-in type stripping, so the config needs no build step. Type stripping runs only erasable TypeScript syntax: an `enum` or a `namespace` in the config stops it from loading.

## Install

```sh
npm install --save-dev @emdash-cms/fleet
```

## The site list

The following `fleet.config.ts` lists two sites that one shared project builds and one site with its own repository:

```ts title="fleet.config.ts"
import { defineFleet } from "@emdash-cms/fleet";

export default defineFleet({
	name: "example-agency",
	defaults: { layout: "shared", groups: ["clients"] },
	sites: {
		bakery: { url: "https://bakery.example.com", tokenEnv: "EMDASH_TOKEN_BAKERY" },
		corner: { url: "https://corner.example.com" },
		harbour: {
			layout: "repo",
			url: "https://harbour.example.com",
			groups: ["clients", "priority"],
		},
	},
});
```

- `name` identifies the fleet. It can't hold a control character. Don't change it once a site is provisioned: each site's database records it, and `provision` and `reconcile` leave a database that records another name alone.
- `sites` is keyed by the site key: up to 40 lower-case letters, digits and hyphens, starting with a letter. Don't rename a key or reuse it for another site: a site's resources are named after its key, and its database records it.
- `url` is the site's address, `http` or `https`, without a user name or a password.
- `layout` is `shared` for a site built from the shared project, or `repo` for a site with its own repository. Every site needs one, from its entry or from `defaults`.
- `groups` names the groups the site belongs to.
- `tokenEnv` names the environment variable that holds the site's EmDash API token. Each site needs its own variable, so `defaults` can't set it. `CLOUDFLARE_API_TOKEN`, `GITHUB_TOKEN`, `EMDASH_ENCRYPTION_KEY` and the credential variables of the provider and the repository hosts are refused, because their values would go to the site. The config can't recognize other credentials, so give each site's token a variable of its own. See [Credentials](#credentials).
- `defaults` applies to every site that doesn't set that field itself. A site's own `groups` replace the default groups. It takes `layout`, `groups`, `project`, `ref` and `sharedBindings`. The default `project` applies to `shared` sites only.

`provision`, `reconcile` and `adopt` read further fields. The following config adds a provider and the shared project:

```ts title="fleet.config.ts"
import { cloudflare } from "@emdash-cms/cloudflare/fleet";
import { defineFleet } from "@emdash-cms/fleet";

export default defineFleet({
	name: "example-agency",
	provider: cloudflare({ accountId: "0123456789abcdef0123456789abcdef", d1Location: "weur" }),
	defaults: { layout: "shared", project: "./site" },
	sites: {
		bakery: { url: "https://bakery.example.com", encryptionKeyEnv: "BAKERY_ENCRYPTION_KEY" },
		corner: { url: "https://corner.example.com", resources: { database: "corner-db" } },
	},
});
```

- `provider` is the platform the sites run on. `list`, `status` and `update` run without one. Every other command stops with exit code 2 when the config names none, except `adopt` for a `repo` site.
- `namePrefix` replaces `emdash` in the resource names the tool derives from a site key, such as `emdash-bakery` and `emdash-bakery-media`. It is up to 14 lower-case letters, digits and hyphens.
- `project` is the path of the site's Astro project, relative to the config.
- `encryptionKeyEnv` names the environment variable that holds the encryption key `provision` gives a new site. Without it, `provision` generates the key. The variable can't be `EMDASH_ENCRYPTION_KEY`, which a project's own build reads, nor `CLOUDFLARE_API_TOKEN`, `GITHUB_TOKEN` or a credential variable of the provider or a repository host, whose value would become the site's key.
- `sharedBindings` lists the storage bindings every site shares. Every other storage binding of the build gets a resource per site.
- `resources` names the resources of an existing site that don't have the derived names: `worker`, `database`, `mediaStorage`, `sessionStore`, and `otherStorage` by binding name.

`update` reads the repository of each `repo` site. The following config lists two sites on GitHub:

```ts title="fleet.config.ts"
import { defineFleet, github } from "@emdash-cms/fleet";

export default defineFleet({
	name: "example-agency",
	repositoryHosts: [github()],
	commitAuthor: { name: "Example Agency", email: "fleet@example.com" },
	defaults: { layout: "repo" },
	sites: {
		harbour: {
			url: "https://harbour.example.com",
			repository: "https://github.com/example-agency/harbour-site",
		},
		lantern: {
			url: "https://lantern.example.com",
			repository: "https://github.com/example-agency/lantern-site",
			ref: "production",
			project: "apps/site",
		},
	},
});
```

- `repositoryHosts` lists the Git hosts of the `repo` sites. A site's `repository` picks its host: `github()` handles `https://github.com/...`, `git({ origin, tokenEnv })` handles one other Git server with a token, and `git()` handles every URL that no other host claims.
- `repository` is the address of the site's repository: an HTTPS or SSH address, or a path on this machine, without a user name or a token. The config refuses a URL with any other scheme, such as `git://` or `ftp://`, plain `http://` to another machine, and a URL with a query, a fragment or an empty path segment. Each site has its own, so `defaults` can't set it.
- `ref` is the branch that update pull requests go to. Default: the repository's default branch.
- `project`, for a `repo` site, is the path of the Astro project inside the repository. Default: the repository's root, whatever `defaults.project` says.
- `commitAuthor` is the author of the commits `update` makes. Default: Git's configured identity. When the config names no author and Git has no identity, as on most CI runners, `update` stops with exit code 2 before it clones anything.

The config is a TypeScript module, so it can compute sites, import a list from another file or read environment variables. An import of another TypeScript file names its extension, as in `./sites.ts`, because Node.js loads the file as it is. Loading the config runs its code.

## Credentials

`status` shows a site's newest available version only when it has an EmDash API token for that site. The token needs the `admin` scope and an Admin user. Without a token, `status` still shows the running version and deployment.

A site's token comes from one of two places:

- The store that `emdash login` fills. Run `npx emdash login --url https://bakery.example.com` once per site.
- The environment variable that the site's `tokenEnv` names. A variable that is set wins over the store, so a CI job can hold one token per site. A variable that is set but empty fails the site, and the store isn't used in its place.

`EMDASH_TOKEN` alone isn't used, because one token can't belong to every site.

A token, and the headers that `emdash login` stored for a site, go to an `https` address only, or to a site on this machine (`localhost`, `127.0.0.1` or `[::1]`). For a site on another machine whose `url` starts with `http://`, `status` still reads the version and deployment when no headers are stored for it, and fails the site instead of sending its token. `adopt`, `provision`, `deploy` and `update` send the stored headers with their health requests under the same rule: for such a site with stored headers, the **health** step fails at once. `remove` needs the site's token for the export, so for such a site it stops before it changes anything.

`update`, and the pull-request column of `status`, need the repository host's token: `GITHUB_TOKEN` for `github()`, or the variable named with `github({ tokenEnv })` or `git({ origin, tokenEnv })`. A token goes only to the server at its host's origin, over HTTPS. It is sent without the whitespace at its ends, and a value of only whitespace counts as not set. A token that holds a line break inside, or another character that no token has, is sent nowhere: `update` fails the site with `CREDENTIAL_UNSENDABLE`, and `status` leaves the site `waiting` and says which variable holds it. A fine-grained GitHub token needs Contents: write, Pull requests: write and Commit statuses: read on the sites' repositories. `provision` for a `repo` site also needs Administration: write or Repository creation: write to create the repository, and Workflows: write when the template holds workflow files. Such a token can't read the check runs of GitHub Actions, so a pull request's checks show as `unknown`; a GitHub App installation token with Checks: read can read them.

The command reads variables from the process environment, and from `.env` and then `.env.local` beside `fleet.config.ts`. A variable from `.env.local` replaces the same variable from `.env`, and a variable that the environment sets wins over both files. `--env-file <path>` names another file to read instead of those two, and can be repeated.

The command reads these files as dotenv text: it doesn't expand variables and runs nothing in them. It prints the files it loaded on stderr. When Git tracks one of the files, or the file that a link among them leads to, the command stops before it reads any site, so add `.env` and `.env.local` to `.gitignore`. Without Git on `PATH`, the command reads the files and says on stderr that it couldn't check them.

## Commands

Every command looks for `fleet.config.ts` in the working directory. `--config <path>` names another file.

### Select sites

`status` reads every site unless some are selected:

- `--site <key>` selects one site. Repeat it for more.
- `--group <name>` selects every site in a group. Repeat it for more.
- `--all` selects every site, and can't be combined with the other two.

`--site` and `--group` add up: `--site harbour --group clients` selects `harbour` and every site in `clients`. The command stops with exit code 2 when a key or a group matches no site.

### `list`

Prints the sites from the config in the order the config lists them. It makes no network call.

```sh
npx emdash-fleet list
```

```txt
KEY      URL                          LAYOUT  GROUPS
bakery   https://bakery.example.com   shared  clients
corner   https://corner.example.com   shared  clients
harbour  https://harbour.example.com  repo    clients, priority
```

`--json` prints the command result instead: the command name, one object per site, and a summary that counts the sites by status. For `list`, every site has the status `done` and no steps. The following output is the result for a fleet with one site:

```json
{
	"command": "list",
	"sites": [
		{
			"key": "bakery",
			"status": "done",
			"steps": [],
			"url": "https://bakery.example.com",
			"layout": "shared",
			"groups": ["clients"]
		}
	],
	"summary": { "done": 1, "failed": 0, "skipped": 0, "waiting": 0 }
}
```

### `status`

Shows what each site is running. It changes nothing, apart from renewing a stored token that has expired: `status` asks the site for a new access token and saves it to the store `emdash login` fills, as the `emdash` CLI does. When the new token can't be saved, `status` uses it for the run and says so on stderr. A token from a `tokenEnv` variable is used as it is.

```sh
npx emdash-fleet status
```

```txt
KEY      VERSION  LATEST  DEPLOYMENT  REACHABLE  HTTP  NOTE
bakery   1.5.0    1.6.0   3f2a9c1e    yes        200   update available
corner   1.6.0    -       7b61d0aa    yes        200   no token
harbour  -        -       -           no         -     no answer from https://harbour.example.com: ENOTFOUND
```

- `VERSION` and `DEPLOYMENT` come from the site's `/_emdash/api/health` route, which needs no token. `DEPLOYMENT` is `-` for a site that reports no deployment ID, and for one whose ID is longer than 128 characters or holds a control character, which `NOTE` then says. A site on Cloudflare reports its Worker version ID once the Worker has a version metadata binding named `CF_VERSION_METADATA`, and a site on another platform reports the `EMDASH_DEPLOYMENT_ID` environment variable. A Worker version ID is cut to its first eight characters.
- `LATEST` is the newest EmDash release the site knows of. It needs a token, see [Credentials](#credentials).
- `REACHABLE` says whether the site answered at all, and `HTTP` is the status of that answer.
- `NOTE` says why a value is missing. It names a variable or a stored header that can't be used, never its value.

The command sends a site's token only after the site answered as EmDash, and it doesn't follow redirects: a site whose `url` redirects, for example from `http://` to `https://`, fails until the entry names the address it redirects to. It reads six sites at a time and waits up to 10 seconds for each answer.

The computer that ran `provision` can still hold the answer that a new site's hostname doesn't exist, for up to the zone's negative caching time. `status` then reaches the site through the zone's nameservers, as `provision` and `deploy` do, and says so in `NOTE`. It doesn't renew an expired stored token that way: until the computer's DNS cache entry expires, that site fails with `the stored token couldn't be renewed: ENOTFOUND`.

When the config names a provider and the provider's credential is set, for Cloudflare `CLOUDFLARE_API_TOKEN`, the table has two more columns before `NOTE`:

```txt
KEY     VERSION  LATEST  DEPLOYMENT  REACHABLE  HTTP  MIGRATIONS  REMOVED     NOTE
bakery  1.5.0    1.6.0   3f2a9c1e    yes        200   2 pending   no          update available
corner  -        -       -           no         -     none        2026-11-29  removed, not in service
```

- `MIGRATIONS` says how many core migrations of the project's build the database of a `shared` site lacks, or `none`. It is `-` for a `repo` site and for a project that isn't built.
- `REMOVED` is the day `remove` took the site out of service, or `no`. A removed site that doesn't answer as EmDash has the status `skipped` and doesn't make the command exit with code 1. The command reads the site's database before it contacts the site, and asks a removed site without the site's stored headers and token, because the hostname may belong to someone else by then. A site whose database it couldn't read isn't sent its token either, so that run shows no newest version for it.

Both values come from the site's database, which the command reads through the provider. It writes nothing there and runs no process. A site whose database it can't read shows `-` in both columns. Without a provider or its credential, the columns are left out and a removed site shows as unreachable. A credential variable that is set but empty, or that holds only whitespace, stops the command with exit code 2 before it asks any site: set it to the credential, or unset it. A credential that the provider refuses to send, such as a token with a line break inside it, stops the command the same way.

When a `repo` site's repository host has its token, the table has the column `PULL REQUEST` before `NOTE`, and the open pull requests are listed under the table:

```txt
KEY      VERSION  LATEST  DEPLOYMENT  REACHABLE  HTTP  PULL REQUEST          NOTE
harbour  1.5.0    1.6.0   7b61d0aa    yes        200   open, checks passing  update available
lantern  1.6.0    1.6.0   0c9e4f12    yes        200   none

Open update pull requests:
  harbour: https://github.com/example-agency/harbour-site/pull/12
```

`PULL REQUEST` is the site's open update pull request with the state of its checks: `passing`, `pending`, `failing`, `none`, or `unknown` when the token can't read them. It is `none` for a site without an open update pull request, and `-` for a site whose pull request wasn't read. A host that refuses its token, or a token that can't be sent, leaves the site `waiting`. After a request that the host refused for its rate limit, the site fails with `RATE_LIMITED`, and no further site asks that host in this run. When the token variable of a selected site's host is set but empty, or holds only whitespace, the command stops with exit code 2 before it asks any site: set it to the token, or unset it to leave the column out.

`--json` prints the command result. Each site has the table's values in full, `status`, and the steps `health` and `latest` with their own status. A `repo` site with a repository also has the step `pull-request` and, while its update pull request is open, `pullRequest` with the URL, title, state and checks. With the two columns, the result names the `provider`, and each site has the step `platform` and, where they were read, `removed`, `removedAt` and `pendingMigrations`.

### `provision <key>`

Creates a new site from its entry, or finishes a run that stopped. Each step looks for its result first and skips what exists. A `shared` site is created from the shared project's existing build. A [`repo` site](#provision-a-repo-site) gets its own repository from a template.

A `shared` site's project has to be built with the `emdash` release that `@emdash-cms/fleet` depends on, because setup runs with the tool's `emdash` and the migrations with the project's. The command stops with exit code 2 before it changes anything when the two versions differ.

```sh
npx emdash-fleet provision bakery --admin owner@example.com --title "Corner Bakery"
```

A `shared` site's steps are **limits**, **database**, **media**, **sessions**, **storage**, **config**, **migrate**, **setup**, **deploy**, **schedule**, **domain**, **health** and **sign-in-link**. The command prints one line per step on stderr. Setup is complete, with the first Admin in place, before the site gets its public address. As in the setup wizard, setup stores seed content that names no locale of its own in the default locale of the project's `i18n` config.

| Option                  | Effect                                                                                                                 |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `--admin <email>`       | Email of the site's first Admin. Required until the site has one. On a site that is set up, the Admin the link is for. |
| `--title <text>`        | The site's title. Default: the seed's title, or the site key.                                                          |
| `--tagline <text>`      | The site's tagline. Default: the seed's.                                                                               |
| `--dry-run`             | Reads the platform, changes nothing and prints each change the command would make.                                     |
| `--print-sign-in-link`  | Prints the Admin's one-time sign-in link when the output isn't an interactive terminal.                                |
| `--link-ttl <duration>` | How long the link is valid, such as `30m` or `4h`. Default: `1h`. At most `24h`.                                       |
| `--external-auth`       | The project signs users in through an external provider, such as Cloudflare Access. The command then issues no link.   |
| `--template <template>` | `repo` layout: the template for an empty repository, in place of the entry's `template`.                               |
| `--pass-env <name>`     | `repo` layout: passes this variable on to the install and the build of the new checkout. Repeatable.                   |

For a `shared` site, `--template` and `--pass-env` stop the command with exit code 2. A passed value is one line, and it is passed on without the whitespace at its ends. The command stops with exit code 2 before it creates anything when the variable isn't set, when its value holds a line break or another control character, or when it's a variable the fleet reads one of its own credentials from.

The sign-in link lets anyone who reads it sign in as the Admin until it is used or expires. Without a terminal and without `--print-sign-in-link`, the **sign-in-link** step reports `waiting` and the command exits with code 3. While the Admin has no passkey, each run issues a new link. For a site whose `url` uses plain `http`, other than on `localhost` or a loopback address, the command issues no link and the step reports `waiting`: the link's token would travel unencrypted, and a browser adds no passkey on such a site.

The command needs the provider's credentials, for Cloudflare `CLOUDFLARE_API_TOKEN`, from the environment or the env files. It never prints a credential or the site's encryption key.

#### Provision a `repo` site

For a site in the `repo` layout, `provision` creates the site's repository, fills it from a template, and builds and deploys the site once from that checkout. Later deploys come from the repository's own pipeline, which you connect.

The entry names the repository and the template, and the config lists the provider and the repository's Git host:

```ts
import { cloudflare } from "@emdash-cms/cloudflare/fleet";
import { defineFleet, github } from "@emdash-cms/fleet";

export default defineFleet({
	name: "example-agency",
	provider: cloudflare({ accountId: "0123456789abcdef0123456789abcdef" }),
	repositoryHosts: [github()],
	sites: {
		harbour: {
			layout: "repo",
			url: "https://harbour.example.com",
			repository: "https://github.com/example-agency/harbour-site",
			template: "github:emdash-cms/templates/starter-cloudflare",
		},
	},
});
```

`template` names a directory of a Git repository the way [giget](https://github.com/unjs/giget) does: `github:<owner>/<repo>/<directory>#<ref>`, also with `gitlab:`, `bitbucket:` or `sourcehut:`. Without `#<ref>` it is the repository's `main`. `provision` resolves the ref to a commit, downloads that commit, and records it in the first commit's message as `Emdash-Fleet-Template`. A template in a private repository is read with the token of the listed repository host whose origin serves it; a fine-grained GitHub token needs Contents: read on the template's repository.

The steps are **limits**, **database**, **media**, **sessions**, **repository**, **checkout**, **storage**, **files**, **build**, **push**, **migrate**, **setup**, **deploy**, **schedule**, **domain**, **health**, **sign-in-link** and **handover**:

- **repository** finds the repository, or creates it private and empty where the repository host can. With `git()`, create the empty repository yourself.
- **checkout** downloads the template for a repository without commits. Otherwise it clones the repository, and says so when `--template` names a template it then didn't use.
- **storage** gives every other storage binding in the template's config a resource of the site's own. The step fails, before it creates any, when such a resource was there before this run created the site's database and the entry doesn't name it under `resources.otherStorage`. Rename or delete it, or name it in the entry, before you run `provision` again: another run finds the database and uses the resource. A second run of the same new site that started at the same time can fail here at a resource the first has just created; run `provision` again once the first has finished.
- **files** writes the deployment config into the project, for Cloudflare into its `cloudflare.config.ts` or its Wrangler config, and sets the package name to the site key. The step fails when that config, or a template's `package.json`, is a symbolic link.
- **build** installs the dependencies with the package manager that `packageManager` in `package.json` names, or else the one the lockfile belongs to, and runs the `build` script. The step fails, and the run pushes nothing, when the build is of another `emdash` release than the tool's or has another version of the provider's package than the fleet config. It also fails when the provider finds that the build doesn't deploy what **files** wrote, or holds something the provider can't set up for each site. The Cloudflare provider checks both for a `cloudflare.config.ts`.
- **push** commits the template, the deployment config and the lockfile, and pushes to the entry's `ref` or the repository's default branch.
- **domain** attaches the custom domain and commits it to the deployment config.
- **handover** lists what you set up for later deploys: the pipeline, and the token it needs. The tool creates no pipeline and stores no credential in the repository.

The tool's commits carry the trailers `Emdash-Fleet: <key>` and `Emdash-Fleet-Tree: <tree>`. Until the site's setup is complete, `provision` uses the repository only when it has no commit, or when every commit on every branch and tag carries them for this site. Any other repository stops the command with exit code 2 before it creates anything. Once setup is complete, the repository is yours. A later run leaves its commits alone. It commits the custom domain only while every commit on the branch still carries the trailers. Once the branch has commits of yours, the tool leaves the deployment config to you, and the **domain** step tells you to check that the config names the domain.

The trailers keep the tool out of a repository that already holds someone's work. They don't prove who wrote a commit: anyone who can push to the repository can write them.

The tool never replaces a commit that isn't its own. When the branch refuses the first commit, the site fails at **push** before anything is deployed. When it refuses the commit with the custom domain, the tool pushes that commit to the branch `emdash-provision`, opens a pull request where the repository host can, and the command exits with code 3. Merge the pull request before the first deploy from the repository, so that the repository's deploys keep the domain as it is attached.

The install and the build run the template's code without any of the fleet's credentials in their environment. `emdash migrate` and the deploy then run from the checkout with the provider's credentials, so a template is code you have to trust. So is what the site's repository holds: a run that still has to set the site up or deploy it builds the repository's branch. Give push access only to people whose code you would run with those credentials.

`provision` makes the checkout where no other user of the machine can put a file above it, by [the rule that `update` follows](#code-that-update-runs). Where that is your cache directory, the install, the build, `emdash migrate` and the provider's processes get a temporary directory of their own inside the run's directory. When there is no directory for the checkout, `provision` stops with exit code 2 before it creates anything.

### `deploy`

Deploys the shared project's existing build to the selected `shared` sites. It needs a selection, and it doesn't build: run the project's build first.

```sh
npx emdash-fleet deploy --group clients --wave-size 2
```

For each site, the steps are **marker**, **database**, **config**, **migrate**, **deploy**, **check** and **health**:

1. The command reads the site's marker and skips a site that was removed.
2. It checks that the database it found by name is the one the running site is bound to.
3. It writes the site's deployment config and applies the build's pending core migrations with the project's `emdash migrate`.
4. It deploys the build.
5. It runs `emdash migrate --check`, then waits until the site's health route reports the build's EmDash version and the new deployment.

A site whose migration fails keeps its old deployment, and so does a site whose database has a migration the build doesn't know: build the project with the newer `emdash` first. While it waits for the health route, the command sends the custom headers that `emdash login --header` stored for the site. A `repo` site in the selection is skipped, because its own pipeline deploys it, and so is a site that `provision` hasn't created yet.

| Option                   | Effect                                                                                                            |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------- |
| `--wave-size <count>`    | How many sites are deployed at the same time. Default: `1`.                                                       |
| `--order <file>`         | A file that names the sites to deploy first. See [Waves](#waves).                                                 |
| `--accept-database <id>` | Deploys the site whose database, found by name, has this ID, although the site runs on another one.               |
| `--timeout <duration>`   | How long a site may take to report the new deployment, such as `90s`, `5m` or `1h`. Default: `2m`. At most `24h`. |
| `--dry-run`              | Reads every selected site, prints the steps and the names of the pending migrations, and changes nothing.         |

When the database found by name isn't the one the site runs on, the site reports `waiting`, nothing is deployed to it, and the command exits with code 3. The message names both databases. Check the one found by name, then run the command again with `--accept-database <id>`: the deploy binds the site to that database. A database in which setup never finished, or one that has no user, can't be accepted, because the deploy would publish a site that anyone can claim.

A site whose deployment the provider won't replace also reports `waiting`, at its **deploy** step, with the build's pending migrations applied. The Cloudflare provider does that for a Worker whose traffic a gradual deployment splits. Finish or roll back that deployment on the platform, then run the command again.

When the config's provider names the package it comes from, as the Cloudflare provider does, `deploy` stops with exit code 2 unless the project has the same version of that package installed.

The command exits with code 2 when it skipped every selected site.

#### Waves

The command deploys the sites in waves of `--wave-size` sites, one wave after another, in the order of the config. When a site fails or reports `waiting`, the other sites of its wave finish and no further wave starts. The sites that weren't reached keep their old deployment and are listed as `skipped`.

`--order <file>` names a text file with one site key per line. Blank lines and lines that start with `#` are skipped. The sites it names are deployed first, in the file's order, and the other selected sites follow in the order of the config. The file doesn't select sites: a key that isn't in the selection is ignored. The command stops with exit code 2 when the file names a key the config doesn't have, or names a key twice.

The following order file deploys two canary sites before the rest:

```txt title="canaries.txt"
# Sites that get every build first
harbour
bakery
```

### `update`

Opens an update pull request in the repository of each selected `repo` site, in [waves](#waves), and waits until each site reports the new EmDash version. It needs a selection, and it deploys nothing: merging the pull request starts the site's own pipeline.

```sh
npx emdash-fleet update --group clients --wave-size 3
```

For each site, the steps are **health**, **repository**, **install**, **plan**, **upgrade**, **push**, **pull-request** and **wait**:

1. The command reads the site's health route. A site that doesn't answer fails here.
2. It finds the repository through the repository host and clones the branch the entry's `ref` names, or the default branch. A repository without a lockfile fails the site.
3. It installs the dependencies from the lockfile with the lockfile's package manager: npm, pnpm, Yarn or Bun.
4. It reads the update's plan from `upgrade-emdash`. The run's version is the `emdash` version the plan installs. When the plan changes nothing, the repository already is on the release and the command goes to the last step.
5. It runs `upgrade-emdash`, which updates the EmDash packages, refreshes the project's EmDash agent skills and writes the work order to `.emdash/UPGRADE.md`.
6. It commits the result with the trailers `Emdash-Fleet: <key>` and `Emdash-Fleet-Tree: <tree>`, and pushes it to the branch `emdash-update`.
7. It opens the pull request `Update EmDash to <version>`, or updates the open one.
8. It waits until the site reports the run's version, and says meanwhile whether the pull request waits for review, has failing checks, or is merged and not deployed yet. When the update doesn't change the installed `emdash` version, the site's health can't show it, and the site is done once the pull request is merged. A host that reads no pull requests, such as `git()`, can't show that merge either: the command then reports the site as `waiting` at once, and you run it again after the merge.

A `shared` site in the selection is skipped, because `deploy` updates it, and so is a `repo` site whose entry names no `repository`.

| Option                 | Effect                                                                                                                        |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `--wave-size <count>`  | How many sites are updated at the same time. Default: `1`.                                                                    |
| `--order <file>`       | A file that names the sites to update first. See [Waves](#waves).                                                             |
| `--timeout <duration>` | How long a site may take to report the new version, such as `30m` or `4h`. Default: `1h`. At most `24h`.                      |
| `--no-wait`            | Opens the pull requests, reads each site and its pull request once, and doesn't wait.                                         |
| `--to <tag>`           | The npm dist-tag to update to. Default: `latest`.                                                                             |
| `--release <version>`  | Fails every site whose plan names another `emdash` version than this one.                                                     |
| `--reopen`             | Opens a new pull request for a version whose pull request was closed without merging.                                         |
| `--pass-env <name>`    | Passes this environment variable on to the install and `upgrade-emdash`, such as a private registry's token. Can be repeated. |

A run updates every site to one version. It takes the version from the first site's plan and fails every later site whose plan or install resolves another one, so a release that comes out in the middle of a run can't mix versions.

While it waits, the command reads each site's health route and its pull request every 30 seconds. On GitHub, one read of an open pull request takes up to three API requests. After a rate-limit answer, the command leaves the pull request alone for as long as the Git host says, and keeps reading the site.

Right after a site's domain is attached, the computer that runs `update` can get the answer that the hostname doesn't exist and keep it for up to the zone's negative caching time. `update` then reaches the site through the zone's nameservers, as `provision`, `deploy` and `status` do, and says so in the health step.

At the timeout, a site whose pull request is still open reports `waiting`, and the command exits with code 3. A site with failing checks, or with a merged pull request that never deployed, fails. Either way no further wave starts.

With `--no-wait`, a site that doesn't run the release yet reports `waiting` with the reason. A waiting site then doesn't hold back the next wave, and the command exits with code 0 unless a site failed. Run the command again, or `status`, to see which sites have caught up.

The command exits with code 2 when it looked at no site: every selected site is a `shared` site or names no `repository`.

Each site has one update branch and at most one open update pull request. The command stops with exit code 2 when two selected sites name the same repository: select one of them, and the other once the first pull request is merged.

A later run does the following:

- The branch holds the same update: the command pushes nothing, sets the pull request's title, text and base branch again, and waits for the site. A description that someone edited on the Git host gets the tool's text back.
- The branch holds only commits of the tool and a newer release is out: the command replaces the commit and updates the open pull request.
- The branch holds a commit from someone else, such as a person who works through the work order there, or a commit of the tool that someone amended: the command leaves the branch as it is and waits for the site. When that branch has no pull request, the site's line says so: open it on the Git host.
- The branch holds a commit from someone else and its pull request is merged already, or was closed for another release: the site fails, because the command can't tell whether the branch is still needed. Delete the branch and run the command again.
- The branch holds a commit from someone else and an older update, and that pull request is merged and deployed during the wait: the site is `waiting`, and its line says to run the command again for the run's version.
- The pull request for the run's version was closed without merging: the site is skipped until a newer release, or until `--reopen`. `--reopen` opens no pull request for a branch with someone else's commits: reopen that one on the Git host.

With `git()`, the command pushes the branch and prints where to open the pull request, because that host has no API for it. The wait then reads only the site's health route. `git()` signs in the way Git is set up on the machine, for example with an SSH key. `git({ origin: "https://git.example.com", tokenEnv: "GIT_SERVER_TOKEN" })` signs in to that one server with a token, and `username` sets the user name that goes with it. When the server names no default branch and the repository has more than one branch, set the entry's `ref`.

Update pull requests can't go to a branch named `emdash-update`.

#### Code that `update` runs

The install and `upgrade-emdash` run each repository's install scripts and dependencies on the machine that runs the command. Those processes get the variables a package manager needs, such as `PATH`, `HOME` and the proxy settings, and none of the fleet's tokens or the rest of the environment. `--pass-env` adds one variable by name, without the whitespace at the ends of its value. The command stops with exit code 2 before the first site when that variable isn't set, when its value holds a line break or another control character, or when it's a variable the fleet reads one of its own credentials from, such as `GITHUB_TOKEN`. A passed value is one line, so a private key can't be passed this way.

That isn't isolation. The code runs as your user and can read what your user can read, such as the `.env` file beside the config and the files in your home directory. Run `update` only for repositories whose code you would run in your own CI. Where someone else can push to a site's repository, run `update` for one site per CI job, with a token for that one repository.

Git gets the repository host's token through a credential helper for that host only. The token isn't part of a URL and isn't written into a clone. Git runs with hooks turned off and without your global ignore file, the push leaves from a new repository that reads none of the clone's configuration, and the commits aren't signed. Git still reads your own Git configuration, such as a proxy or a URL rewrite. It doesn't follow a redirect from an `https` address to plain `http`, and a rewrite of an `https` address to `http` fails too. The command runs Git outside the clone, and only a Git in a directory that `PATH` names by its absolute path, so a file of a repository can't run in Git's place. When only a relative `PATH` entry leads to Git, the command stops with exit code 2 before the first site and says that Git isn't installed.

Package managers and Node read the directories above the one they run in, so the command makes each checkout where no other user of the machine can put a file above it. That is the system's temporary directory when only you and root can write to it and to every directory above it, as on macOS. On Windows it is always the temporary directory, which is your own. Otherwise, as with `/tmp` on Linux, the checkouts go to `emdash-fleet` in your cache directory, which is `$XDG_CACHE_HOME` or `~/.cache`. When other users can write there or above it too, the command stops with exit code 2 before the first site, and names the directory and who can write to it. A directory that its group can write is one of those, also when you are the group's only member, because the command can't read who is in a group. When the command names a directory of yours that its group can write, take the group's write permission away from it (`chmod g-w`). Otherwise set `TMPDIR` to a directory that only you can write and that is below no directory other users can write, so not to one in `/tmp`. Set it in the shell that starts the command: the command doesn't read it from an env file.

Where the checkouts go to the cache directory, the install and `upgrade-emdash` also get a temporary directory of their own inside the run's directory, as `TMPDIR`, `TMP` and `TEMP`. Node and package managers load cached code from the temporary directory, so an entry another user puts there would run as you.

The pull request lists the changed files that are generated: the work order, the lockfile and the agent skills. Every other file that changed while the update and the project's install scripts ran is listed by name for review.

### `reconcile`

Compares the selected entries with the platform. It needs a selection.

```sh
npx emdash-fleet reconcile --all
```

`reconcile` finishes the provisioning of a site that `provision` started, skips a site that was removed, reports a site whose schedule or custom domain is missing, and lists the resources under the fleet's name prefix that no entry names, each with the fleet in its marker, `no marker`, or the reason the marker couldn't be read. It creates nothing for a site that `provision` didn't create, and it leaves a site with nothing missing as it is. A site that stopped before it had its Admin reports `waiting`: finish it with `provision <key> --admin <email>`. It takes `--print-sign-in-link`, `--link-ttl` and `--external-auth` as `provision` does, for the sites it finishes.

`reconcile --site <key> --restore` brings back a site that `remove` took out of service. It sets the site's schedule, attaches its custom domain, and then takes the removal out of the site's database. It takes exactly one `--site`, and the site's entry has to be in the config. For a `shared` site the project has to be built: the command writes the site's deployment config from the build first, so the schedule is the one the build names. It creates no storage. When the build names storage that the site doesn't have, because the project gained it after the removal or it was deleted since, the command stops before the schedule and names it: create it on the platform under that name, then run the command again. A `repo` site's config is in its repository, so the site gets the provider's default schedule, and the command says to run the repository's deploy pipeline if its config names another one. When the platform has no schedule left for the site, the command stops before it attaches the domain, and the site stays removed: free a schedule and run the command again. To bring the site to the current build afterwards, run `deploy --site <key>`.

Before it changes anything, the command reads which database the site's deployment is bound to. When that isn't the database found by name, the site reports `waiting` and the command exits with code 3: the domain would go to a deployment that serves the other database, while the removal is taken out of the one found by name. Check both, then run the command again with `--accept-database <id>` and the ID from the message. The command refuses a site whose deployment is bound to no database. It also refuses when setup never finished in the database the site runs on, or that database has no user, because the first visitor could claim the restored site.

`reconcile --abandon <key>` deletes the resources of a provisioning nobody has used yet. It lists them and asks first; without a terminal it needs `--yes`. It keeps the media storage, session store and other storage that the entry names under `resources`, because something else can use them: another entry can name the same storage, and storage the entry names can be in use outside the fleet. It deletes the Worker and the database even when the entry names them under `resources.worker` and `resources.database`. It refuses once the Admin has signed in or registered a passkey, or the site has another user. It also refuses a database that `provision` wouldn't use, and a deployment under the site's name that runs on another database or on none. When it can't tell which other storage the site has, because neither the project's build nor the site's generated config is there or because the provider refuses one of the site's storage names, it deletes nothing.

### `remove <key>`

Takes a site out of service and keeps its data. The site's database, media storage, session store, other storage and deployment stay on the platform.

```sh
npx emdash-fleet remove bakery --out ./exports
```

Before it changes anything, the command checks that the database found by name is the one the site runs on, that the URL answers as EmDash, and that the site accepts its token for an export. The token needs the `transfer:export` scope and comes from the variable the entry's `tokenEnv` names, or from `emdash login`. Without such a token the command exits with code 2. When the site reports a deployment ID and the provider knows which deployment is running, the command also stops if the two differ, before it sends the token: the URL then answers from something other than the site's deployment. The comparison catches a wrong URL in the entry. It doesn't prove who answers, because a site doesn't have to report an ID. The checks and the export send the custom headers that `emdash login --header` stored for the site. An `EMDASH_HEADERS` variable in your shell isn't passed to the export, because it can hold another site's headers. After the **database** step, which reports that check, the steps are:

1. **export:** writes the site to `<dir>/<key>.emdash` with `emdash site export`. `--out <dir>` is required. An export that hasn't finished after 60 minutes is stopped, and the site stays in service. Run the command again with the same `--out`: the export goes on where it stopped.
2. **marker:** records in the site's database that the site was removed. From then on `deploy` and `reconcile` skip it.
3. **domain:** detaches the custom domain. A site that the tool deployed has no other public address, so it stops serving. A `repo` site can have another one when its repository's config sets it. The command doesn't look for an address someone added to the deployment by hand, such as a Workers Route or a `workers.dev` URL: turn those off on the platform.
4. **schedule:** removes the site's schedule, so it no longer counts against the account's limit.

The command then lists what is left for you: delete the entry from the config, and delete the database, the media storage, the session store, any other storage and the deployment once you no longer need the data. For a `repo` site, also disable the repository's deploy pipeline, because its next run would deploy the site again.

The export holds the site's content and its users' personal data. Keep it like a backup.

When the database found by name isn't the one the site runs on, the site reports `waiting`, nothing is changed, and the command exits with code 3. The export holds what the running site serves, and the removal is recorded in the database found by name. Check both, then run the command again with `--accept-database <id>`. The closing list then names both databases. A database in which setup never finished can't be accepted. The command also stops with exit code 2 when the site's deployment is gone and the site isn't marked as removed, because it can't compare the databases.

When the **domain** or **schedule** step fails, run the command again. A site that is already marked as removed isn't exported a second time, and the run finishes the steps that are missing.

When the **export** or **marker** step fails, the site is still in service. The command never writes over an export: when `<dir>/<key>.emdash` exists and the site isn't marked as removed, it stops with exit code 2. Move the file away, or pass another directory to `--out`, and run the command again. It then exports the site again.

### `adopt <key>`

Checks the entry of a site that already exists, and changes nothing.

```sh
npx emdash-fleet adopt bakery
```

The command reads the site's health route and stops unless the URL answers as EmDash. For a `shared` site it then checks that the site's deployment and database exist under the derived names or the names in `resources`, that the database it found is the one the running site is bound to, and that the database carries no other fleet's name. For a `repo` site whose entry names a `repository`, it checks through the repository host that the repository exists and has a commit, and says which branch update pull requests go to. That check needs the repository host's token and no provider.

### Exit codes

| Code | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0    | The command finished, and every site it worked on reached the target state.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| 1    | At least one site failed: for `status`, it didn't answer, didn't answer as EmDash, failed to report its newest version, or has a token variable or a stored header that can't be used; for the other commands, a step failed.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| 2    | The command stopped before changing anything: no config, a config that doesn't load or validate, wrong arguments, an `--env-file` that doesn't exist, an env file that can't be read, that Git tracks or that Git couldn't check, a missing provider, credential or build, a build from another `emdash` release than the tool's, a limit reached, a database the fleet doesn't own, a `deploy` that skipped every selected site, an `update` with no selected `repo` site that names a `repository` or with two selected sites that name the same one, Git that isn't installed or has no identity for the commits, no directory for the run's files that other users of the machine can't write to or above, a repository no host handles, a repository that holds someone's commits, or a `remove` without a token for the export. |
| 3    | No site failed, but at least one waits for a person: `status` got its token refused or found that its stored token can't be used (sign in again with `emdash login`, or replace the token), `provision` or `reconcile` didn't print the Admin's sign-in link, `provision` opened a pull request for a `repo` site's custom domain, `reconcile` found a site without its Admin, `deploy`, `remove` or `reconcile --restore` found a site that runs on another database than the one found by name, `deploy` found a deployment that the provider won't replace, or an update pull request was still open at the timeout. `update --no-wait` exits with code 0 for sites that wait.                                                                                                                                                     |

`reconcile` reports a site it can't work on as failed, with exit code 1, where `provision` would stop with code 2. It also exits with code 1 when it couldn't read the whole list of resources that no entry names. `reconcile --abandon` exits with code 2 when it refuses.

## Library

Each command is also a function that returns the command result, for tools that call it without the CLI:

```ts
import { list, loadFleetConfig } from "@emdash-cms/fleet";

const fleet = await loadFleetConfig({ cwd: "/path/to/fleet" });
const result = list(fleet);
```

`status()` takes the same fleet. The following example loads the env files, reads two sites and prints the ones that failed:

```ts
import { loadFleetConfig, loadFleetEnv, status } from "@emdash-cms/fleet";

const fleet = await loadFleetConfig({ cwd: "/path/to/fleet" });
const { env } = await loadFleetEnv(fleet);
const result = await status(fleet, { env, select: { sites: ["bakery", "corner"] } });

for (const site of result.sites) {
	if (site.status === "failed") console.error(site.key, site.error?.message);
}
```

`loadFleetEnv()` returns the variables and never changes `process.env`. It throws a `FleetUsageError` with a `code` for an env file that is missing or tracked by Git, as `status()` does for a selection that matches no site.

`loadFleetConfig()` throws a `FleetConfigError` with a `code` when the config is missing, doesn't load or is invalid. For an invalid config, the message names the path of the first wrong value it finds, such as `sites.bakery.url`. A process imports a config file once, so a second call for the same path returns the config as it was first loaded, even if the file has changed.

`provision()`, `deploy()`, `update()`, `remove()`, `restore()`, `reconcile()`, `abandon()` and `adopt()` take the same fleet and return the command result. `runWaves()` runs any per-site function in waves, as `deploy()` does. `provision()` returns the sign-in link in the result only when `signInLink` is set. It trims `admin`, and throws a `FleetUsageError` with the code `OPTION_INVALID` for a value that isn't an email address.

## Write a provider

A provider implements `FleetProvider` from `@emdash-cms/fleet`: it finds or creates a site's database, media storage and session store by name, deploys a build, and attaches the site's hostname. Name a site's other storage with `otherStorageName()`, which refuses a name that belongs to another site of the fleet. A provider that starts a process of its own registers a function that stops it with `onStopSignal()`, so the process ends when the command is interrupted, and calls the function that `onStopSignal()` returns once the process has ended. `@emdash-cms/cloudflare/fleet` is the provider for Cloudflare.

`@emdash-cms/fleet/conformance` holds the tests a provider has to pass. It needs `vitest`. The following test file runs them against the local test provider, which keeps its platform in a directory:

```ts title="tests/conformance.test.ts"
import {
	describeProviderConformance,
	localProvider,
	localSiteFetch,
	type LocalProviderOptions,
} from "@emdash-cms/fleet/conformance";

describeProviderConformance("local", {
	async create(root) {
		const options: LocalProviderOptions = { root };
		return {
			provider: localProvider(options),
			env: { EMDASH_FLEET_LOCAL_TOKEN: "local-token" },
			fetchSite: localSiteFetch(root),
			siteUrl: (key) => `https://${key}.example.com`,
			async prepareProject(_projectDir, build) {
				options.otherStorage = [build.otherStorage];
			},
		};
	},
});
```

The harness creates an empty platform for each test. `prepareProject` adds the provider's own build output to the fixture project, and `fetchSite` answers the health route of the sites the platform serves.

To provision sites in the `repo` layout, a provider also implements `writeRepositoryConfig()`. It writes the deployment config that the site's own pipeline deploys with into the checkout of the site's repository: the site's resources, and the custom domain once it is attached. The file is committed, so it holds no secret, and a second call on the result changes nothing. A provider whose deployment config is code that the build runs also implements `checkRepositoryBuild()`. `provision` calls it after the build and before the push, and it throws `BUILD_INVALID` when the build doesn't deploy what `writeRepositoryConfig()` wrote, or holds something the provider can't set up for each site. `pipelineSetup()` returns what the operator sets up for that pipeline, such as the token it needs. The suite tests `writeRepositoryConfig()` and `pipelineSetup()` when the harness has `prepareRepositoryProject`, which writes the project source that `writeRepositoryConfig()` edits into an empty directory.

## Write a repository host

A repository host implements `RepositoryHost` from `@emdash-cms/fleet`. It has a `name`, and it names the `origin` of the repository URLs it handles and the variables of its credentials in `credentialEnv`. The config holds the host without a context. Each command calls `withContext({ env })` and calls every other method on the host that returns, so read the token from that `env`, not from `process.env`. `sendableToken(env, name)` returns it without the whitespace at its ends and throws a `RepositoryHostError` with the code `CREDENTIAL_UNSENDABLE` for a token that no header can carry. The host finds a repository with its default branch in `findRepository()`, and tells Git how to sign in with `gitCredentials()`. A host with an API also implements `ensurePullRequest()`, which opens the pull request or sets the title, the text and the base branch of the open one, and `pullRequest()`; without them, `update` pushes the branch and prints where to open the pull request. A host that can create repositories implements `createRepository()`, which creates the repository without a commit and returns a repository that already exists as it is; without it, `provision` needs the repository to exist. `github()` and `git()` are the hosts in this package.

`@emdash-cms/fleet/conformance` holds the tests a repository host has to pass. The following test file runs them against the local test host, which keeps its repositories and pull requests in a directory:

```ts title="tests/repository-host.test.ts"
import {
	describeRepositoryHostConformance,
	LocalGitHost,
	localRepositoryHost,
} from "@emdash-cms/fleet/conformance";

describeRepositoryHostConformance("local", {
	async create(root) {
		const platform = new LocalGitHost(root);
		return {
			host: localRepositoryHost({ root }),
			env: {},
			repositoryUrl: (name) => platform.url(`agency/${name}`),
			createRepository: (name, options) =>
				platform.createRepository(
					`agency/${name}`,
					options?.empty ? undefined : { "README.md": "# Site\n" },
				),
			pushBranch: async (name, branch) => {
				await platform.commit(`agency/${name}`, branch, { "update.txt": "1.6.0\n" }, "An update");
			},
			mergePullRequest: (url) => platform.mergePullRequest(url),
			closePullRequest: (url) => platform.closePullRequest(url),
		};
	},
});
```

`commit` and `commitMessages` are optional. With them, the suite also runs `provision` for a `repo` site in the host's repositories, with the local test provider: into an empty repository, again after a run that stopped, and against a repository that holds someone else's commit.

The harness creates a Git host without repositories for each test. For a real Git host, `createRepository`, `pushBranch`, `mergePullRequest` and `closePullRequest` do what a person would do there, against a test organization or recorded responses.
