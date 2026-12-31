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
- `url` is the site's address, without a user name, a password or a path. The tool can't manage a site that runs under a path, as with Astro's `base`. It has to be `https`, or `http` for a site on this machine: `localhost`, `127.0.0.1` or `[::1]`.
- `layout` is `shared` for a site built from the shared project, or `repo` for a site with its own repository. Every site needs one, from its entry or from `defaults`.
- `groups` names the groups the site belongs to.
- `tokenEnv` names the environment variable that holds the site's EmDash API token. Each site needs its own variable, so `defaults` can't set it. `CLOUDFLARE_API_TOKEN`, `GITHUB_TOKEN`, `EMDASH_ENCRYPTION_KEY` and the credential variables of the provider and the repository hosts are refused, because their values would go to the site. The config can't recognize other credentials, so give each site's token a variable of its own. See [Credentials](#credentials).
- `defaults` applies to every site that doesn't set that field itself. A site's own `groups` replace the default groups. It takes `layout`, `groups`, `project`, `ref` and `sharedBindings`. The default `project` applies to `shared` sites only.

`provision`, `reconcile` and `adopt` read further fields. The following config adds the shared project and the provider from `@emdash-cms/cloudflare`, which you install beside `@emdash-cms/fleet`:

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
- `encryptionKeyEnv` names the environment variable that holds the encryption key `provision` gives a new site. Without it, `provision` generates the key. A generated key is lost when the site's deployment is deleted, and the next `provision` gives the site a new one; a key in the variable survives it. The variable can't be `EMDASH_ENCRYPTION_KEY`, which a project's own build reads, nor `CLOUDFLARE_API_TOKEN`, `GITHUB_TOKEN` or a credential variable of the provider or a repository host, whose value would become the site's key.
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

A site's token, and the headers that `emdash login` stored for the site, go only to the address in its `url`. The config refuses plain `http` to another machine, because they could be read on their way there. The commands send the stored headers when they ask the site for its health. [`deploy`](#deploy) and [`remove`](#remove) make an exception for an adopted site whose hostname isn't a custom domain of its deployment.

`update`, and the pull-request column of `status`, need the repository host's token: `GITHUB_TOKEN` for `github()`, or the variable named with `github({ tokenEnv })` or `git({ origin, tokenEnv })`. A token goes only to the server at its host's origin, over HTTPS, or over plain HTTP when that server is on this machine. It is sent without the whitespace at its ends, and a value of only whitespace counts as empty. A token that holds a line break inside, or another character that no token has, is sent nowhere: `update` fails the site with `CREDENTIAL_UNSENDABLE`, and `status` leaves the site `waiting` and says which variable holds it. A fine-grained GitHub token needs Contents: write, Pull requests: write and Commit statuses: read on the sites' repositories. `provision` for a `repo` site also needs Administration: write or Repository creation: write to create the repository, and Workflows: write when the template holds workflow files. Such a token can't read the check runs of GitHub Actions, so a pull request's checks show as `unknown`; a GitHub App installation token with Checks: read can read them.

The command reads variables from the process environment, and from `.env` and then `.env.local` beside `fleet.config.ts`. A variable from `.env.local` replaces the same variable from `.env`, and a variable that the environment sets wins over both files. `--env-file <path>` names another file to read instead of those two, and can be repeated. It can't be a pipe such as a shell's `<(…)`, because Node.js empties it before the command can read it.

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

- `VERSION` and `DEPLOYMENT` come from the site's `/_emdash/api/health` route, which needs no token. `DEPLOYMENT` is `-` for a site that reports no deployment ID, and for one whose ID can't be shown, which `NOTE` then says. A site on Cloudflare reports its Worker version ID once the Worker has a version metadata binding named `CF_VERSION_METADATA`, and a site on another platform reports the `EMDASH_DEPLOYMENT_ID` environment variable. A Worker version ID is cut to its first eight characters.
- `LATEST` is the newest EmDash release the site knows of. It needs a token, see [Credentials](#credentials).
- `REACHABLE` says whether the site answered, and `HTTP` is the status of that answer. An answer that breaks off counts as none.
- `NOTE` says why a value is missing. It names a variable or a stored header that can't be used, never its value. A header name that can't be sent isn't shown either, because it can hold part of the value.

The command sends a site's token only after the site answered as EmDash, and it doesn't follow redirects: a site whose `url` redirects, for example to a `www.` hostname, fails until the entry names the address it redirects to. It reads six sites at a time and waits up to 10 seconds for each answer.

Right after a site's domain is attached, the computer that runs a command can hold the answer that the hostname doesn't exist, for up to the zone's negative caching time. `provision`, `deploy`, `update` and `status` then reach the site through the zone's nameservers and say so, `status` in `NOTE` and the others in the health step. `status` doesn't renew an expired stored token that way: until the computer's DNS cache entry expires, that site fails with `the stored token couldn't be renewed: ENOTFOUND`.

When the config names a provider and the provider's credential is set, for Cloudflare `CLOUDFLARE_API_TOKEN`, the table has two more columns before `NOTE`:

```txt
KEY     VERSION  LATEST  DEPLOYMENT  REACHABLE  HTTP  MIGRATIONS  REMOVED     NOTE
bakery  1.5.0    1.6.0   3f2a9c1e    yes        200   2 pending   no          update available
corner  -        -       -           no         -     none        2026-11-29  removed, not in service
```

- `MIGRATIONS` says how many core migrations of the project's build the database of a `shared` site lacks, or `none`. It is `-` for a `repo` site and for a project that isn't built.
- `REMOVED` is the day `remove` took the site out of service, or `no`. A removed site that doesn't answer as EmDash has the status `skipped` and doesn't make the command exit with code 1. The command reads the site's database before it contacts the site, and asks a removed site without the site's stored headers and token, because the hostname may belong to someone else by then. A site whose database it couldn't read may be a removed one, and so may a site whose database holds another site's marker or one this version can't read, or doesn't have EmDash's tables, so the command asks it the same way. That run shows no newest version for it, and a site that answers only with its stored headers, such as one behind Cloudflare Access, fails in that run.

Both values come from the site's database, which the command reads through the provider. It writes nothing there and runs no process. A site whose database it can't read, or whose database holds a marker that isn't the site's own, shows `-` in both columns. A database without EmDash's tables shows `-` under `REMOVED`, and when it has no tables at all, every migration of the build as pending. Without a provider or its credential, the columns are left out and a removed site shows as unreachable. The command then can't tell that a site was removed. It asks the site like any other: the stored headers go out with the first request, and the token goes to whatever answers there as EmDash, or the refresh token when the stored login has expired. Stored headers can open more than this one site, for example a Cloudflare Access service token that several sites share. So delete a removed site's entry from every copy of the config. A credential variable that is set but empty, or that holds only whitespace, stops the command with exit code 2 before it asks any site: set it to the credential, or unset it. A credential that the provider refuses to send, such as a token with a line break inside it, stops the command the same way.

When a `repo` site's repository host has its token, the table has the column `PULL REQUEST` before `NOTE`, and the open pull requests are listed under the table:

```txt
KEY      VERSION  LATEST  DEPLOYMENT  REACHABLE  HTTP  PULL REQUEST          NOTE
harbour  1.5.0    1.6.0   7b61d0aa    yes        200   open, checks passing  update available
lantern  1.6.0    1.6.0   0c9e4f12    yes        200   none

Open update pull requests:
  harbour: https://github.com/example-agency/harbour-site/pull/12
```

`PULL REQUEST` is the site's open update pull request with the state of its checks: `passing`, `pending`, `failing`, `none`, or `unknown` when the token can't read them or GitHub didn't answer for them. It is `none` for a site without an open update pull request, and `-` for a site whose pull request wasn't read. A host that refuses its token, or a token that can't be sent, leaves the site `waiting`. After a request that the host refused for its rate limit, the site fails with `RATE_LIMITED`, and no further site asks that host in this run. When the token variable of a selected site's host is set but empty, or holds only whitespace, the command stops with exit code 2 before it asks any site: set it to the token, or unset it to leave the column out.

`--json` prints the command result. Each site has the table's values in full, `status`, and the steps `health` and `latest` with their own status. A `repo` site with a repository also has the step `pull-request` and, while its update pull request is open, `pullRequest` with the URL, title, state and checks. With the two columns, the result names the `provider`, and each site has the step `platform` and, where they were read, `removed`, `removedAt` and `pendingMigrations`.

### `provision <key>`

Creates a new site from its entry, or finishes a run that stopped. Each step looks for its result first and skips what exists. A `shared` site is created from the shared project's existing build. A [`repo` site](#provision-a-repo-site) gets its own repository from a template.

A `shared` site's project has to be built with the `emdash` release that `@emdash-cms/fleet` depends on, because setup runs with the tool's `emdash` and the migrations with the project's. The command stops with exit code 2 before it changes anything when the two versions differ.

```sh
npx emdash-fleet provision bakery --admin owner@example.com --title "Corner Bakery"
```

A `shared` site's steps are **limits**, **database**, **media**, **sessions**, **storage**, **config**, **migrate**, **setup**, **deploy**, **schedule**, **domain**, **health** and **sign-in-link**. The command prints one line per step on stderr. Setup is complete, with the first Admin in place, before the site gets its public address. As in the setup wizard, setup stores seed content that names no locale of its own in the default locale of the project's `i18n` config.

| Option                  | Effect                                                                                                                                                                                                                      |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--admin <email>`       | Email of the site's first Admin. Required until the site has one. On a site that is set up, the Admin the link is for.                                                                                                      |
| `--title <text>`        | The site's title. Default: the seed's title, or the site key.                                                                                                                                                               |
| `--tagline <text>`      | The site's tagline. Default: the seed's.                                                                                                                                                                                    |
| `--dry-run`             | Reads the platform, changes nothing and prints each change the command would make.                                                                                                                                          |
| `--print-sign-in-link`  | Prints the Admin's one-time sign-in link also in a CI job or without an interactive terminal.                                                                                                                               |
| `--link-ttl <duration>` | How long the link is valid, such as `30m` or `4h`. Default: `1h`. At most `24h`.                                                                                                                                            |
| `--external-auth`       | The project signs users in through an external provider, such as Cloudflare Access, so the command issues no link. Default: what the build says. A run for a finished `repo` site builds nothing, so pass the option there. |
| `--template <template>` | `repo` layout: the template for an empty repository, in place of the entry's `template`.                                                                                                                                    |
| `--accept-repository`   | `repo` layout: uses a repository that exists already for a new site.                                                                                                                                                        |
| `--pass-env <name>`     | `repo` layout: passes this variable on to the install and the build of the new checkout. Repeatable.                                                                                                                        |

`--no-external-auth` overrules a build that signs users in through an external provider.

For a `shared` site, `--template`, `--accept-repository` and `--pass-env` stop the command with exit code 2. For a `repo` site, the variables that the install and the build get follow [the rules of `update`](#code-that-update-runs), those passed with `--pass-env` and those they get anyway.

The sign-in link lets anyone who reads it sign in as the Admin until it is used or expires. The command prints it on a terminal, unless the variable `CI` is set, as it is in most CI jobs. Otherwise, without `--print-sign-in-link`, the **sign-in-link** step reports `waiting` and the command exits with code 3. While the Admin has no passkey, each run issues a new link.

The command needs the provider's credentials, for Cloudflare `CLOUDFLARE_API_TOKEN`, from the environment or the env files. It never prints a credential or the site's encryption key, and takes both out of the output of the programs it runs. A value shorter than six characters stays in that output, because it could be part of an ordinary word.

On a deployed site, the **deploy** step fails when the deployment binds another session store, media storage or other storage than the one found by name, for example because one on D1 or KV was created again since the last deploy, and says to deploy the site. For a `repo` site, it says to bind the storage in the repository's config and run the repository's deploy pipeline. While the site's deployment splits its traffic between versions, the site reports `waiting` and the command changes nothing.

Of two runs for one new site, only one sends the encryption key. The other reports `waiting` at its **deploy** step; run it again once the first has ended. A run that was killed during the site's first deploy holds up the next one for at most ten minutes, and the message says until when. A run that can't reach the site's database for ten minutes, for example because its computer sleeps, loses its turn as well. Let it end before you start another one, because it can still send its own key.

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

- **repository** finds the repository, or creates it private and empty where the repository host can. With `git()`, create the empty repository yourself. Until the site is set up and deployed, the run stops at a repository that the host reports as not private, with `REPOSITORY_NOT_PRIVATE`. Until then, where the host can create repositories, the run also stops, with `REPOSITORY_EXISTS`, at a repository that exists already and that the site's database doesn't name: someone else can have made it, and they could read what the run pushes. When it's yours, or an earlier run created it, check who can read it and pass `--accept-repository`. The **setup** step records the repository in the site's database, and later runs that use the same one don't need the option. A run that fails between this step and **setup** says that the next one needs it. A repository that appears while the run is on its way fails this step too, also with the option.
- **checkout** downloads the template. The run does that first, and stops before it creates anything when the provider can't use the template's deployment config. A later run of a site that isn't set up and deployed yet downloads it again: such a run builds the template and never what the repository holds, so the entry or `--template` has to name it then too. For a finished site the step clones the repository, and says so when `--template` names a template it then didn't use.
- **storage** gives every other storage binding in the template's config a resource of the site's own. When such a resource exists before the site's database does, and the entry doesn't name it under `resources.otherStorage`, the command stops with exit code 2 before it creates anything: rename or delete the resource, or name it in the entry. The step looks once more before it creates any, and fails at a resource that appeared during the run. Rename, delete or name that one before you run `provision` again: the next run finds the database and uses the resource. A second run of the same new site that started at the same time can fail here at a resource the first has just created; run `provision` again once the first has finished.
- **files** writes the deployment config into the project, for Cloudflare into its `cloudflare.config.ts` or its Wrangler config, and sets the package name to the site key. The step fails when that config, or a template's `package.json`, is a symbolic link.
- **build** installs the dependencies with the package manager that `packageManager` in `package.json` names, or else the one the lockfile belongs to, and runs the `build` script. The step fails, and the run pushes nothing, when the build is of another `emdash` release than the tool's or has another version of the provider's package than the fleet config. It also fails when the provider finds that the build doesn't deploy what **files** wrote, or holds something the provider can't set up for each site. The Cloudflare provider checks both for a `cloudflare.config.ts`.
- **push** commits the template, the deployment config and the lockfile, and pushes to the entry's `ref` or the repository's default branch. Its line names the pipeline files the template brings, which the Git host or a CI service runs from that push on; `--dry-run` downloads the template and lists them before anything is created. A later run of an unfinished site commits what differs on top.
- **domain** attaches the custom domain and commits it to the deployment config.
- **handover** lists what you set up for later deploys: the pipeline, and the token it needs. The tool creates no pipeline and stores no credential in the repository. After a run that set the schedule of a site that is set up and deployed, the list also says to run the pipeline if the repository's config names a schedule of its own: such a run sets only the provider's default.

The command stops with `ENCRYPTION_KEY_MISSING`, before it reads the repository, when the site is set up and its deployment has no `EMDASH_ENCRYPTION_KEY`. Its own deploy sends the key, so that state comes from a deploy the repository's pipeline made before the command's own, after a run that stopped between setup and its deploy or after the deployment was deleted, or from a deleted secret. A site that isn't set up yet gets the key with the deploy of the template's build. Set the secret on the deployment yourself, then run `provision` again.

The tool's commits carry the trailers `Emdash-Fleet: <key>` and `Emdash-Fleet-Tree: <tree>`. Until the site's setup is complete, `provision` uses the repository only when it has no commit, or when every commit on every branch and tag carries them for this site. Any other repository stops the command with exit code 2 before it creates anything. Once setup is complete, the repository is yours. A later run leaves its commits alone. While such a site has no deployment, `provision` deploys it only when the branch holds the tool's commits alone, and otherwise stops with exit code 2 and lists what the repository's pipeline needs. The pipeline's deploy sends no encryption key, so set `EMDASH_ENCRYPTION_KEY` on the new deployment yourself. It commits the custom domain only while every commit on the branch still carries the trailers. Once the branch has commits of yours, the tool leaves the deployment config to you, and the **domain** step tells you to check that the config names the domain. For a site that is set up and deployed, `provision` creates no other storage either, and binds none that the config doesn't name yet, because storage under such a name can be what a removed site left behind. When the config on the branch has a binding for such storage, the **domain** step names it and leaves the config as it is. Put the ID or name of storage that belongs to the site into the config yourself. The command also doesn't compare that other storage with what the deployment binds, because the repository's config names it and the command doesn't build a finished site's repository. The **storage** step says so.

The trailers keep the tool out of a repository that already holds someone's work. They don't prove who wrote a commit: anyone who can push to the repository can write them. So `provision` never builds what the repository holds. With the provider's credentials it runs only the template's code, at the commit the run resolved. Until a site is set up and deployed, a commit that carries the trailers without being the tool's is followed by one that holds the template, the deployment config and the lockfile again.

The tool never replaces a commit that isn't its own. When the branch refuses the first commit, the site fails at **push** before anything is deployed. When it refuses the commit with the custom domain, the tool pushes that commit to the branch `emdash-provision`, opens a pull request where the repository host can, and the command exits with code 3. Merge the pull request before the first deploy from the repository, so that the repository's deploys keep the domain as it is attached.

The install and the build run the template's code without any of the fleet's credentials in their environment. `emdash migrate` and the deploy then run from the checkout with the provider's credentials, so a template is code you have to trust. The checkout holds the template at the commit the run resolved, never a file from the site's repository.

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

A site whose migration fails keeps its old deployment, and so does a site whose database has a migration the build doesn't know: build the project with the newer `emdash` first. When the deploy fails after the migrations, the old build runs on the migrated database until the next run of the command. While it waits for the health route, the command sends the custom headers that `emdash login --header` stored for the site. An adopted site whose hostname isn't a custom domain of its deployment is asked without them, because someone else can have the hostname by then. When headers were held back and a proxy can have given the answer, such as a sign-in page, the site ends as `waiting`: check yourself that it is up, or attach the hostname to the deployment as a custom domain. A `repo` site in the selection is skipped, because its own pipeline deploys it, and so is a site that `provision` hasn't created yet.

| Option                   | Effect                                                                                                            |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------- |
| `--wave-size <count>`    | How many sites are deployed at the same time. Default: `1`.                                                       |
| `--order <file>`         | A file that names the sites to deploy first. See [Waves](#waves).                                                 |
| `--accept-database <id>` | Deploys the site whose database, found by name, has this ID, although the site runs on another one.               |
| `--timeout <duration>`   | How long a site may take to report the new deployment, such as `90s`, `5m` or `1h`. Default: `2m`. At most `24h`. |
| `--dry-run`              | Reads every selected site, prints the steps and the names of the pending migrations, and changes nothing.         |

When the database found by name isn't the one the site runs on, the site reports `waiting`, nothing is deployed to it, and the command exits with code 3. The message names both databases. Check the one found by name, then run the command again with `--accept-database <id>`: the deploy binds the site to that database. A database in which setup never finished, or one that has no user, can't be accepted, because the deploy would publish a site that anyone can claim.

A site whose deployment the provider won't replace also reports `waiting`, at its **database** step, before any migration is applied. The Cloudflare provider does that for a Worker whose traffic a gradual deployment splits. Finish or roll back that deployment on the platform, then run the command again. When the split starts while the command is at work on the site, the site reports `waiting` at its **deploy** step instead, with the build's pending migrations applied.

When the config's provider names the package it comes from, as the Cloudflare provider does, `deploy` stops with exit code 2 unless the project has the same version of that package installed.

The command exits with code 2 when it skipped every selected site.

A site that `provision` created or began to create, and that has its database and no deployment, reports `waiting`, and nothing is deployed to it: `provision <key>` creates what is missing. An adopted site in that state fails, because the tool can't create its deployment: deploy it the way it was deployed before you adopted the site. A site that `provision` created waits the same way when its custom domain isn't attached: `deploy` needs the custom domain that `provision` attached. One case is deployed all the same: setup is complete, and the deployment isn't bound to media storage, a session store or other storage found by name. `provision` can't go on there before a deploy, so `deploy` binds the site to that storage, leaves the health check out and reports `waiting` at its **health** step, and `provision <key>` then attaches the domain. An adopted site is deployed without one.

When a site's database has no user account, the first person the site's sign-in lets through becomes its Admin. With EmDash's own sign-in that is anyone who opens the site's setup, so `deploy` leaves such a site `waiting` at its **database** step, in a dry run too, and deploys the others. Have the site's owner sign in to the running site, then run the command again. A build with an external sign-in, such as Cloudflare Access, is deployed, and the step says who becomes the Admin. `deploy` reads the sign-in from the build's migration manifest. A build made with an `emdash` version that doesn't record it there waits too.

When a site's deployment is bound to another media storage, session store or other storage than the one found by name, the **deploy** step names the one found, in a dry run too: the deploy binds the site to it, and the site no longer reads the one it was bound to.

#### Waves

The command deploys the sites in waves of `--wave-size` sites, one wave after another, in the order of the config. When a site fails, the other sites of its wave finish and no further wave starts. The sites that weren't reached keep their old deployment and are listed as `skipped`. A site that reports `waiting` doesn't stop the waves: it waits for a person and says nothing about the build, so the command goes on with the other sites and exits with code 3 when no site failed.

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

For each site, the steps are **marker**, **health**, **repository**, **install**, **plan**, **upgrade**, **push**, **pull-request** and **wait**:

1. When the provider's credential is set, the command first reads the site's marker in its database. A site that `remove` took out of service is skipped and gets no request, because its hostname may belong to someone else by then. A site whose database can't be read may be a removed one, so it is asked without the headers that `emdash login --header` stored for it, here and while the command waits. While it waits for a site, the command reads the marker again when the last read is more than five minutes old, so a site that is removed during a wait is skipped from then on. Then the command reads the site's health route. A site that doesn't answer fails here. When that is a site that answers only with its stored headers, the message says that they weren't sent: name the site's database under `resources` when it has another name than the derived one, or run the command without the provider's credential when the provider can't read that database at all. Without a provider or its credential, the command can't know that a site was removed and asks it like every other site, with the headers stored for it. Once someone else has the site's hostname, those headers go to them, and they can open more than one site: delete a removed site's entry from every copy of the config. A credential variable of the provider that is set but empty stops the command with exit code 2 before the first site.
2. It finds the repository through the repository host and clones the branch the entry's `ref` names, or the default branch. A repository without a lockfile fails the site. So does a repository that holds a symbolic link to a place outside the checkout or in its `.git`, because a file written through such a link would land there, and one that holds a link whose name or target isn't valid UTF-8, because the command can't check where it leads. Remove the link, or point it at a place inside the repository.
3. It installs the dependencies from the lockfile with the lockfile's package manager: npm, pnpm, Yarn or Bun. Then it looks at the repository's links again, because a link into `node_modules` leads somewhere only once the install has run.
4. It reads the update's plan from `upgrade-emdash`. The run's version is the `emdash` version the plan installs. When the plan changes nothing, the repository already is on the release and the command goes to the last step.
5. It runs `upgrade-emdash`, which updates the EmDash packages, refreshes the project's EmDash agent skills and writes the work order to `.emdash/UPGRADE.md`. The check in step 2 covers the links the repository holds. It doesn't cover a link that the repository's code makes while the update runs: that code runs as your user and can write the file itself. When `.emdash/UPGRADE.md` is a symbolic link after the upgrade, or lies behind one that leads out of the checkout or into its `.git`, the site fails, and the command writes nothing through it.
6. It commits the result with the trailers `Emdash-Fleet: <key>` and `Emdash-Fleet-Tree: <tree>`, and pushes it to the branch `emdash-update`. The work order is in the commit also when the repository's `.gitignore` names `.emdash/`.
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

At the timeout, a site whose pull request is still open reports `waiting`, and the command exits with code 3. A site with failing checks, or with a merged pull request that never deployed, fails. Either way no further wave starts.

With `--no-wait`, a site that doesn't run the release yet reports `waiting` with the reason. A waiting site then doesn't hold back the next wave, and the command exits with code 0 unless a site failed. Run the command again, or `status`, to see which sites have caught up.

The command exits with code 2 when it looked at no site: every selected site is a `shared` site or names no `repository`.

Each site has one update branch and at most one open update pull request. The command stops with exit code 2 when two selected sites name the same repository: select one of them, and the other once the first pull request is merged. It knows a GitHub repository by its HTTPS and its SSH address. On another Git host it takes those two addresses for two repositories, so write the repository the same way in both entries.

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

The install and `upgrade-emdash` run each repository's install scripts and dependencies on the machine that runs the command. Those processes get the variables a package manager needs, such as `PATH`, `HOME` and the proxy settings, and none of the fleet's tokens or the rest of the environment. `--pass-env` adds one variable by name, without the whitespace at the ends of its value. The command stops with exit code 2 before it changes anything when that variable isn't set, when its value holds a line break or another control character, when it's a variable the fleet reads one of its own credentials from, such as `GITHUB_TOKEN`, when it's `EMDASH_TOKEN` or `EMDASH_HEADERS`, or when it holds the value of one of those, alone or inside a longer value. It stops the same way when a variable that those processes get anyway, such as `HTTPS_PROXY`, holds the value of one of the fleet's credentials. In a CI job, `NODE_AUTH_TOKEN` is often set to the same secret as `GITHUB_TOKEN`: give the install a token of its own that can only read packages. A passed value is one line, so a private key can't be passed this way.

That isn't isolation. The code runs as your user and can read what your user can read, such as the `.env` file beside the config and the files in your home directory. It can also read the environment of the running command, so a token that exists only in a CI job's environment isn't out of its reach either. Run `update` only for repositories whose code you would run in your own CI. `update` doesn't need the provider's credential: it only reads with it whether a site was removed. Where someone else can push to a site's repository, leave that credential unset, because the repository's code can read it. `update` then can't tell that a site was removed, so delete the entry of a removed site right away, as `remove` tells you to. Run `update` there for one site per CI job, with a token for that one repository.

Git gets the repository host's token through a credential helper for that host only. The token isn't part of a URL and isn't written into a clone. Git runs with hooks turned off and without your global ignore file, the push leaves from a new repository that reads none of the clone's configuration, and the commits aren't signed. Git still reads your own Git configuration, such as a proxy or a URL rewrite. It doesn't follow a redirect from an `https` address to plain `http`, and a rewrite of an `https` address to `http` fails too. A repository at an `http` address, which the config accepts only for this machine, is reached without a proxy, and Git follows no redirect from it, unless your own Git configuration sets a proxy or redirects for that one address. Write the address as the server serves it, with `.git` at its end where the server wants it. The command runs Git outside the clone, and only a Git in a directory that `PATH` names by its absolute path, so a file of a repository can't run in Git's place. When only a relative `PATH` entry leads to Git, the command stops with exit code 2 before the first site and says that Git isn't installed.

Package managers and Node read the directories above the one they run in, and they load cached code from the temporary directory, so a file another user of the machine puts there would run as you. Where other users can write to the temporary directory or above it, as with `/tmp` on Linux, the checkouts go to `emdash-fleet` in your cache directory, `$XDG_CACHE_HOME` or `~/.cache`, and the install and `upgrade-emdash` get a temporary directory of their own there. When other users can write to the cache directory too, the command stops with exit code 2 before the first site, and the message says which permission to change or how to set `TMPDIR`. On Windows, the command uses your temporary directory without this check: run it on a machine whose other users you trust.

The pull request names first every changed file that it knows as a pipeline or as a part of one, such as a workflow under `.github/workflows`, an action under `.github/actions` or a `netlify.toml`. It knows the common CI services at their default paths, not every file that a pipeline runs. It then lists the changed files that an update writes: the work order, the lockfile at the project's root or above it, and the files below `skills/` in a dot directory of the project, where `upgrade-emdash` refreshes the agent skills. The command doesn't check what is in them. A changed `package.json` or `pnpm-workspace.yaml` is named, without a statement about what changed in it. Of the other files that changed while the update and the project's install scripts ran, the first 20 are listed by name, and the text says when the list is cut.

### `reconcile`

Compares the selected entries with the platform. It needs a selection.

```sh
npx emdash-fleet reconcile --all
```

`reconcile` finishes the provisioning of a site that `provision` started, skips a site that was removed, reports a site whose schedule or custom domain is missing, and lists the resources under the fleet's name prefix that no entry names, each with the fleet in its marker, `no marker`, or the reason the marker couldn't be read. It creates nothing for a site that `provision` didn't create, and it leaves a site with nothing missing as it is. Without `--restore`, it skips a `repo` site: run `provision <key>` again to finish one. A provisioned site whose deployment binds another session store, media storage or other storage than the one found by name fails at the **deploy** step until it is deployed. A site whose deployment runs on another database than the one found by name, and an adopted site whose deployment runs on other storage than the one found, fail, and the message names both ways: the right storage under `resources`, or a deploy when the site should move. A site whose deployment splits its traffic between versions reports `waiting`, even one that was removed. A site that stopped before it had its Admin reports `waiting`: finish it with `provision <key> --admin <email>`. It takes `--print-sign-in-link`, `--link-ttl` and `--external-auth` as `provision` does, for the sites it finishes.

`reconcile --site <key> --restore` brings back a site that `remove` took out of service. It sets the site's schedule, attaches its custom domain, and then takes the removal out of the site's database. It takes exactly one `--site`, and the site's entry has to be in the config. For a `shared` site the project has to be built: the command writes the site's deployment config from the build first, so the schedule is the one the build names. It creates no storage. When the build names storage that the site doesn't have, because the project gained it after the removal or it was deleted since, the command stops before the schedule and says what to create. A `repo` site's config is in its repository, so the site gets the provider's default schedule, and the command says to run the repository's deploy pipeline if its config names another one. When the platform has no schedule left for the site, the command stops before it attaches the domain, and the site stays removed. To bring the site to the current build afterwards, run `deploy --site <key>`.

When the database found by name isn't the one the site runs on, the site waits for `--accept-database <id>`, as in [`deploy`](#deploy): the domain would go to a deployment that serves the other database, while the removal is taken out of the one found by name. The command refuses a site whose deployment is bound to no database, or to one that was deleted, because such a deployment can't serve the site: bind it to the database found by name first. While the deployment splits its traffic between versions, the site reports `waiting` and nothing is changed. A split that starts while the command is at work stops it only where it attaches the domain: the site then waits at its **domain** step, still marked as removed. Run the command again once the split is over. The command also refuses when setup never finished in the database the site runs on, or that database has no user, because the first visitor could claim the restored site. When the site's deployment is bound to another media storage, session store or other storage than the one found by name, the command's closing list says so: deploy the site to move it to the one found, or name the one it runs on under `resources` in its entry. For a `repo` site, the repository's config decides what its pipeline binds. When the provider couldn't name the site's other storage, the closing list says that it wasn't checked.

`reconcile --abandon <key>` deletes the resources of a provisioning nobody has used yet. It lists them and asks first; without a terminal it needs `--yes`. It keeps the media storage, session store and other storage that the entry names under `resources`, because something else can use them: another entry can name the same storage, and storage the entry names can be in use outside the fleet. It deletes the Worker and the database even when the entry names them under `resources.worker` and `resources.database`. It refuses once the Admin has signed in or registered a passkey, or the site has another user. It also refuses a database that `provision` wouldn't use, a deployment under the site's name that runs on another database or on none, and a deployment that splits its traffic between versions. When it can't tell which other storage the site has, because neither the project's build nor the site's generated config is there or because the provider refuses one of the site's storage names, it deletes nothing.

### `remove <key>`

Takes a site out of service and keeps its data. The site's database, media storage, session store, other storage and deployment stay on the platform.

```sh
npx emdash-fleet remove bakery --out ./exports
```

Before it changes anything, the command checks that the database found by name is the one the site runs on, that the URL answers as EmDash, and that the site accepts its token for an export. A site that `provision` set up also has to have its custom domain attached: without it, another server can answer at the URL. The token needs the `transfer:export` scope and comes from the variable the entry's `tokenEnv` names, or from `emdash login`. Without such a token the command exits with code 2. When the site reports a deployment ID and the provider knows which deployment is running, the command also stops if the two differ, before it sends the token: the URL then answers from something other than the site's deployment. The comparison catches a wrong URL in the entry. For an adopted site whose hostname isn't a custom domain of its deployment, it is also the only sign that the hostname is still the site's, and no proof: the site's health route shows the ID to anyone. So the command asks such a site without its stored headers first, and stops unless the answer names the deployment that is running. When it stops there, attach the hostname to the deployment as a custom domain, or give the site another custom domain and make that its `url`, and run it again. After that, the checks and the export send the custom headers that `emdash login --header` stored for the site. An `EMDASH_HEADERS` variable in your shell isn't passed to the export, because it can hold another site's headers. While the site's deployment splits its traffic between versions, the site reports `waiting` at the **database** step and nothing is changed. After the **database** step, which reports that check, the steps are:

1. **export:** writes the site to `<dir>/<key>.emdash` with `emdash site export`. `--out <dir>` is required. An export that hasn't finished after 60 minutes is stopped, and the site stays in service. Run the command again with the same `--out` within a day: the export goes on where it stopped. After that it starts anew, so the file holds what changed on the site since, and it keeps the downloaded files that are still the same.
2. **marker:** records in the site's database that the site was removed. From then on `deploy` and `reconcile` skip it.
3. **domain:** detaches the custom domain. A site that the tool deployed has no other public address, so it stops serving. A `repo` site can have another one when its repository's config sets it. The command doesn't look for an address someone added to the deployment by hand, such as a Workers Route or a `workers.dev` URL: turn those off on the platform. An adopted site without a custom domain is asked once more if its deployment still exists: while its URL answers as EmDash, the site reports `waiting`. Take that address off on the platform and run the command again. When the answer doesn't tell, such as a sign-in page or a server error, the step says so and the removal goes on: check the deployment's addresses on the platform.
4. **schedule:** removes the site's schedule, so it no longer counts against the account's limit.

The command then lists what is left for you: delete the entry from every copy of the config right away, because a run without the provider's credential can't tell that the site was removed, and delete the database, the media storage, the session store, any other storage and the deployment once you no longer need the data. For a `repo` site, also disable the repository's deploy pipeline, because its next run would deploy the site again. The list names media storage, a session store or other storage found by name that the deployment isn't bound to: look at the deployment's bindings before you delete storage. When the provider couldn't name the site's other storage, the list says that it wasn't checked. While the site is `waiting`, the list says nothing about deleting: the next run still needs the entry and the storage.

The export holds the site's content and its users' personal data. Keep it like a backup. On macOS and Linux, the command writes it so that only your user can read it, and the **export** step fails when `--out` names a directory that belongs to another user or that others can write to. It also fails when an unfinished export left `<key>.emdash.parts` there open to other users, as `emdash site export` run by hand usually does. Remove that directory to start the download again. The step doesn't check the directories above `--out`: whoever can write to one of those can put another directory in its place.

When the database found by name isn't the one the site runs on, the site reports `waiting`, nothing is changed, and the command exits with code 3. The export holds what the running site serves, and the removal is recorded in the database found by name. Check both, then run the command again with `--accept-database <id>`. When both still exist, the closing list then names them. When the database the site runs on was deleted, there is nothing to export: if the site should run on the one found by name, deploy it first. A database in which setup never finished can't be accepted. The command also refuses a site whose own setup never finished, because there is nothing to export: `reconcile --abandon <key>` deletes such a site in the `shared` layout, and for a `repo` site you finish its setup first or delete its resources on the platform. The command also stops with exit code 2 when the site's deployment is gone and the site isn't marked as removed, because it can't compare the databases.

When the **domain** or **schedule** step fails, run the command again. A site that is already marked as removed isn't exported a second time, and the run finishes the steps that are missing.

When the **export** or **marker** step fails, the site is still in service. The command never writes over an export: when `<dir>/<key>.emdash` exists and the site isn't marked as removed, it stops with exit code 2. Move the file away, or pass another directory to `--out`, and run the command again. It then exports the site again.

### `adopt <key>`

Checks the entry of a site that already exists, and changes nothing.

```sh
npx emdash-fleet adopt bakery
```

For a `shared` site the command checks that the site's deployment and database exist under the derived names or the names in `resources`, that the database it found is the one the running site is bound to, that the running site binds no other media storage, session store or other storage than the ones found, and that the database holds an EmDash site whose setup is complete, carries no other fleet's name and doesn't record the site as removed. Only then does it read the site's health route, and it stops unless the URL answers as EmDash. When the provider can't name the site's other storage, for example because the project has no build, the command says that it didn't check it. For a `repo` site it reads the health route, and when the entry names a `repository`, it checks through the repository host that the repository exists and has a commit, and says which branch update pull requests go to. That check needs the repository host's token and no provider, and like `update` it stops with exit code 2 when a variable that Git gets, such as `HTTPS_PROXY`, holds the value of one of the fleet's credentials. When the config names a provider and its credential is set, the command reads the `repo` site's database first, as `update` does: it stops at a site that the fleet removed, and it asks a site whose database it couldn't read without the headers stored for it. A credential variable of the provider that is set but empty stops the command with exit code 2, as it does for `update`.

### Exit codes

| Code | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 0    | The command finished, and every site it worked on reached the target state.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| 1    | At least one site failed: for `status`, it didn't answer, didn't answer as EmDash, failed to report its newest version, or has a token variable or a stored header that can't be used; for the other commands, a step failed.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| 2    | The command stopped before changing anything, and the message says why. That includes a `deploy` that skipped every selected site, and an `update` with no selected `repo` site that names a `repository`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| 3    | No site failed, but at least one waits for a person: `status` got its token refused or found that its stored token can't be used (sign in again with `emdash login`, or replace the token), `provision` or `reconcile` didn't print the Admin's sign-in link or found another run at the site's first deploy, `provision` opened a pull request for a `repo` site's custom domain, `reconcile` found a site without its Admin, `deploy`, `remove` or `reconcile --restore` found a site that runs on another database than the one found by name, or one whose deployment splits its traffic between versions, `deploy` found a site that `provision` hasn't finished or one that has no user, `deploy` asked an adopted site without the headers stored for it and got an answer that a proxy can have given, such as a sign-in page, `remove` found an adopted site that still answers at its URL, an update pull request was still open at the timeout, or neither the site nor the Git host can show whether an update was merged. `update --no-wait` exits with code 0 for sites that wait. |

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

`provision()`, `deploy()`, `update()`, `remove()`, `restore()`, `reconcile()`, `abandon()` and `adopt()` take the same fleet and return the command result. `runWaves()` runs any per-site function in waves, as `deploy()` does. `provision()` returns the sign-in link in the result only when `signInLink` is set. It trims `admin`, and throws a `FleetUsageError` with the code `OPTION_INVALID` for a value that isn't an email address. Don't let two `provision()` or `reconcile()` calls overlap in one process: while a site's setup runs, the languages of its build apply to the whole process.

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

A repository host implements `RepositoryHost` from `@emdash-cms/fleet`. It has a `name`, and it names the `origin` of the repository URLs it handles and the variables of its credentials in `credentialEnv`. The config holds the host without a context. Each command calls `withContext({ env, withheld })` and calls every other method on the host that returns, so read the token from that `env`, not from `process.env`. `withheld` names the variables that hold any of the fleet's credentials: a host that starts a program keeps them out of its environment. `sendableToken(env, name)` returns it without the whitespace at its ends and throws a `RepositoryHostError` with the code `CREDENTIAL_UNSENDABLE` for a token that no header can carry. The host finds a repository with its default branch in `findRepository()`, and sets `private` on the result when it knows who can read the repository, and tells Git how to sign in with `gitCredentials()`. A host with an API also implements `ensurePullRequest()`, which opens the pull request or sets the title, the text and the base branch of the open one, and `pullRequest()`; without them, `update` pushes the branch and prints where to open the pull request. A host that can create repositories implements `createRepository()`, which creates the repository private and without a commit, and returns a repository that already exists as it is, with `existed: true`; without it, `provision` needs the repository to exist. `github()` and `git()` are the hosts in this package.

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
