# @emdash-cms/fleet

Run many EmDash sites from one site list. Each site stays an ordinary EmDash site with its own deployment, database, media storage and users. `fleet.config.ts` names every site, and the `emdash-fleet` command reads it.

This release has two commands, `list` and `status`.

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

- `name` identifies the fleet.
- `sites` is keyed by the site key: up to 40 lower-case letters, digits and hyphens, starting with a letter.
- `url` is the site's address, without a user name, a password or a path. The tool can't manage a site that runs under a path, as with Astro's `base`. It has to be `https`, or `http` for a site on this machine: `localhost`, `127.0.0.1` or `[::1]`.
- `layout` is `shared` for a site built from the shared project, or `repo` for a site with its own repository. Every site needs one, from its entry or from `defaults`.
- `groups` names the groups the site belongs to.
- `tokenEnv` names the environment variable that holds the site's EmDash API token. Each site needs its own variable, so `defaults` can't set it. `CLOUDFLARE_API_TOKEN`, `GITHUB_TOKEN` and `EMDASH_ENCRYPTION_KEY` are refused, because their values would go to the site. The config can't recognize other credentials, so give each site's token a variable of its own. See [Credentials](#credentials).
- `defaults` applies to every site that doesn't set that field itself. A site's own `groups` replace the default groups.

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

### Exit codes

| Code | Meaning                                                                                                                                                                                                                            |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0    | The command finished.                                                                                                                                                                                                              |
| 1    | `status`: at least one site didn't answer, didn't answer as EmDash, failed to report its newest version, or has a token variable or a stored header that can't be used.                                                            |
| 2    | The command stopped before doing anything: no config, a config that doesn't load or validate, wrong arguments, an `--env-file` that doesn't exist, or an env file that can't be read, that Git tracks, or that Git couldn't check. |
| 3    | `status`: no site failed, but at least one site refused its token, or its stored token can't be used. Sign in again with `emdash login`, or replace the token.                                                                     |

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
