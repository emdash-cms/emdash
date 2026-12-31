# @emdash-cms/fleet

Run many EmDash sites from one site list. Each site stays an ordinary EmDash site with its own deployment, database, media storage and users. `fleet.config.ts` names every site, and the `emdash-fleet` command reads it.

`list` and `status` read the fleet. `provision` creates a site on the platform the config names, `reconcile` finishes a run that stopped, and `adopt` checks the entry of a site that already exists. [Run Many Sites with emdash-fleet](https://docs.emdashcms.com/deployment/fleet/) walks through creating a site on Cloudflare.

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
- `tokenEnv` names the environment variable that holds the site's EmDash API token. Each site needs its own variable, so `defaults` can't set it. `CLOUDFLARE_API_TOKEN`, `GITHUB_TOKEN`, `EMDASH_ENCRYPTION_KEY` and the provider's credential variables are refused, because their values would go to the site. The config can't recognize other credentials, so give each site's token a variable of its own. See [Credentials](#credentials).
- `defaults` applies to every site that doesn't set that field itself. A site's own `groups` replace the default groups. It takes `layout`, `groups`, `project` and `sharedBindings`.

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

- `provider` is the platform the sites run on. `list` and `status` run without one. Every other command stops with exit code 2 when the config names none, except `adopt` for a `repo` site.
- `namePrefix` replaces `emdash` in the resource names the tool derives from a site key, such as `emdash-bakery` and `emdash-bakery-media`. It is up to 14 lower-case letters, digits and hyphens.
- `project` is the path of the site's Astro project, relative to the config.
- `encryptionKeyEnv` names the environment variable that holds the encryption key `provision` gives a new site. Without it, `provision` generates the key. A generated key is lost when the site's deployment is deleted, and the next `provision` gives the site a new one; a key in the variable survives it. The variable can't be `EMDASH_ENCRYPTION_KEY`, which a project's own build reads, nor `CLOUDFLARE_API_TOKEN`, `GITHUB_TOKEN` or one of the provider's credential variables, whose value would become the site's key.
- `sharedBindings` lists the storage bindings every site shares. Every other storage binding of the build gets a resource per site.
- `resources` names the resources of an existing site that don't have the derived names: `worker`, `database`, `mediaStorage`, `sessionStore`, and `otherStorage` by binding name.

The config is a TypeScript module, so it can compute sites, import a list from another file or read environment variables. An import of another TypeScript file names its extension, as in `./sites.ts`, because Node.js loads the file as it is. Loading the config runs its code.

## Credentials

`status` shows a site's newest available version only when it has an EmDash API token for that site. The token needs the `admin` scope and an Admin user. Without a token, `status` still shows the running version and deployment.

A site's token comes from one of two places:

- The store that `emdash login` fills. Run `npx emdash login --url https://bakery.example.com` once per site.
- The environment variable that the site's `tokenEnv` names. A variable that is set wins over the store, so a CI job can hold one token per site. A variable that is set but empty fails the site, and the store isn't used in its place.

`EMDASH_TOKEN` alone isn't used, because one token can't belong to every site.

A site's token, and the headers that `emdash login` stored for the site, go only to the address in its `url`. The config refuses plain `http` to another machine, because they could be read on their way there. The commands send the stored headers when they ask the site for its health.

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

`--json` prints the command result. Each site has the table's values in full, `status`, and the steps `health` and `latest` with their own status.

### `provision <key>`

Creates a new site in the `shared` layout from its entry and the shared project's existing build, or finishes a run that stopped. Each step looks for its result first and skips what exists.

The project has to be built with the `emdash` release that `@emdash-cms/fleet` depends on, because setup runs with the tool's `emdash` and the migrations with the project's. The command stops with exit code 2 before it changes anything when the two versions differ.

```sh
npx emdash-fleet provision bakery --admin owner@example.com --title "Corner Bakery"
```

The steps are **limits**, **database**, **media**, **sessions**, **storage**, **config**, **migrate**, **setup**, **deploy**, **schedule**, **domain**, **health** and **sign-in-link**. The command prints one line per step on stderr. Setup is complete, with the first Admin in place, before the site gets its public address. As in the setup wizard, setup stores seed content that names no locale of its own in the default locale of the project's `i18n` config.

| Option                  | Effect                                                                                                                                           |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `--admin <email>`       | Email of the site's first Admin. Required until the site has one. On a site that is set up, the Admin the link is for.                           |
| `--title <text>`        | The site's title. Default: the seed's title, or the site key.                                                                                    |
| `--tagline <text>`      | The site's tagline. Default: the seed's.                                                                                                         |
| `--dry-run`             | Reads the platform, changes nothing and prints each change the command would make.                                                               |
| `--print-sign-in-link`  | Prints the Admin's one-time sign-in link also in a CI job or without an interactive terminal.                                                    |
| `--link-ttl <duration>` | How long the link is valid, such as `30m` or `4h`. Default: `1h`. At most `24h`.                                                                 |
| `--external-auth`       | The project signs users in through an external provider, such as Cloudflare Access, so the command issues no link. Default: what the build says. |

`--no-external-auth` overrules a build that signs users in through an external provider.

The sign-in link lets anyone who reads it sign in as the Admin until it is used or expires. The command prints it on a terminal, unless the variable `CI` is set, as it is in most CI jobs. Otherwise, without `--print-sign-in-link`, the last step reports `waiting` and the command exits with code 3. While the Admin has no passkey, each run issues a new link.

The command needs the provider's credentials, for Cloudflare `CLOUDFLARE_API_TOKEN`, from the environment or the env files. It never prints a credential or the site's encryption key, and takes both out of the output of the programs it runs. A value shorter than six characters stays in that output, because it could be part of an ordinary word.

On a deployed site, the **deploy** step fails when the deployment binds another session store, media storage or other storage than the one found by name, for example because one on D1 or KV was created again since the last deploy, and says to deploy the site. While the site's deployment splits its traffic between versions, the site reports `waiting` and the command changes nothing.

Of two runs for one new site, only one sends the encryption key. The other reports `waiting` at its **deploy** step; run it again once the first has ended. A run that was killed during the site's first deploy holds up the next one for at most ten minutes, and the message says until when. A run that can't reach the site's database for ten minutes, for example because its computer sleeps, loses its turn as well. Let it end before you start another one, because it can still send its own key.

### `reconcile`

Compares the selected entries with the platform. It needs a selection.

```sh
npx emdash-fleet reconcile --all
```

`reconcile` finishes the provisioning of a site that `provision` started, reports a site whose schedule or custom domain is missing, and lists the resources under the fleet's name prefix that no entry names, each with the fleet in its marker, `no marker`, or the reason the marker couldn't be read. It creates nothing for a site that `provision` didn't create, and it leaves a site with nothing missing as it is. A provisioned site whose deployment binds another session store, media storage or other storage than the one found by name fails at the **deploy** step until it is deployed. A site whose deployment runs on another database than the one found by name, and an adopted site whose deployment runs on other storage than the one found, fail, and the message names both ways: the right storage under `resources`, or a deploy when the site should move. A site whose deployment splits its traffic between versions reports `waiting`. A site that stopped before it had its Admin reports `waiting`: finish it with `provision <key> --admin <email>`. It takes `--print-sign-in-link`, `--link-ttl` and `--external-auth` as `provision` does, for the sites it finishes.

`reconcile --abandon <key>` deletes the resources of a provisioning nobody has used yet. It lists them and asks first; without a terminal it needs `--yes`. It keeps the media storage, session store and other storage that the entry names under `resources`, because something else can use them: another entry can name the same storage, and storage the entry names can be in use outside the fleet. It deletes the Worker and the database even when the entry names them under `resources.worker` and `resources.database`. It refuses once the Admin has signed in or registered a passkey, or the site has another user. It also refuses a database that `provision` wouldn't use, a deployment under the site's name that runs on another database or on none, and a deployment that splits its traffic between versions. When it can't tell which other storage the site has, because neither the project's build nor the site's generated config is there or because the provider refuses one of the site's storage names, it deletes nothing.

### `adopt <key>`

Checks the entry of a site that already exists, and changes nothing.

```sh
npx emdash-fleet adopt bakery
```

For a `shared` site the command checks that the site's deployment and database exist under the derived names or the names in `resources`, that the database it found is the one the running site is bound to, that the running site binds no other media storage, session store or other storage than the ones found, and that the database holds an EmDash site whose setup is complete, carries no other fleet's name and doesn't record the site as removed. Only then does it read the site's health route, and it stops unless the URL answers as EmDash. When the provider can't name the site's other storage, for example because the project has no build, the command says that it didn't check it. For a `repo` site it reads the health route only.

### Exit codes

| Code | Meaning                                                                                                                                                                                                                                                                                                                                                      |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 0    | The command finished, and every site it worked on reached the target state.                                                                                                                                                                                                                                                                                  |
| 1    | At least one site failed: for `status`, it didn't answer, didn't answer as EmDash, failed to report its newest version, or has a token variable or a stored header that can't be used; for the other commands, a step failed.                                                                                                                                |
| 2    | The command stopped before changing anything, and the message says why.                                                                                                                                                                                                                                                                                      |
| 3    | No site failed, but at least one waits for a person: `status` got its token refused or found that its stored token can't be used (sign in again with `emdash login`, or replace the token), `provision` or `reconcile` didn't print the Admin's sign-in link or found another run at the site's first deploy, or `reconcile` found a site without its Admin. |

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

`provision()`, `reconcile()`, `abandon()` and `adopt()` take the same fleet and return the command result. `provision()` returns the sign-in link in the result only when `signInLink` is set. It trims `admin`, and throws a `FleetUsageError` with the code `OPTION_INVALID` for a value that isn't an email address. Don't let two `provision()` or `reconcile()` calls overlap in one process: while a site's setup runs, the languages of its build apply to the whole process.

## Write a provider

A provider implements `FleetProvider` from `@emdash-cms/fleet`: it finds or creates a site's database, media storage and session store by name, deploys a build, and attaches the site's hostname. Name a site's other storage with `otherStorageName()`, which refuses a name that belongs to another site of the fleet. `@emdash-cms/cloudflare/fleet` is the provider for Cloudflare.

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
