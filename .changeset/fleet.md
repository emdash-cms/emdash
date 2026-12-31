---
"@emdash-cms/fleet": minor
---

Adds `@emdash-cms/fleet`, a command-line tool for operators who run many EmDash sites, such as an agency with one site per client. The `emdash-fleet` command reads every site from one list in `fleet.config.ts`, and creates, deploys, updates and removes sites from it. Each site stays an ordinary EmDash site with its own deployment, database, media storage and users.

A site has one of two layouts. `shared` sites are all deployed from one project, by `emdash-fleet deploy`. A `repo` site has its own repository, which `provision` fills from a template, and that repository's own pipeline deploys it.

```ts
import { cloudflare } from "@emdash-cms/cloudflare/fleet";
import { defineFleet, github } from "@emdash-cms/fleet";

export default defineFleet({
	name: "example-agency",
	provider: cloudflare({ accountId: "0123456789abcdef0123456789abcdef", d1Location: "weur" }),
	repositoryHosts: [github()],
	sites: {
		bakery: {
			layout: "shared",
			project: "./site",
			url: "https://bakery.example.com",
		},
		harbour: {
			layout: "repo",
			url: "https://harbour.example.com",
			repository: "https://github.com/example-agency/harbour-site",
			template: "github:emdash-cms/templates/starter-cloudflare",
		},
	},
});
```

`defaults` sets `layout`, `groups`, `project`, `ref`, `template` and `sharedBindings` for every site that doesn't set them. The config doesn't load when `defaults` holds a field that belongs to one site, such as `url`.

```sh
npx emdash-fleet provision bakery --admin owner@example.com --title "Corner Bakery"
```

#### Commands

- `list` prints each site's key, URL, layout and groups, without any network call.
- `status` shows each site's running EmDash version and deployment, the newest available version and whether the site is reachable. With the provider's credential it also shows how many core migrations a `shared` site's database lacks and the day a site was removed. With the repository host's token it shows a `repo` site's open update pull request and its checks.
- `provision <key>` creates a site: the database, media storage and session store, the core migrations, setup with the first Admin, a first deploy with the site's encryption key, the schedule, the custom domain, a health check and a one-time sign-in link for the Admin. For a `repo` site it also creates the repository, fills it from the template, and builds and pushes the first commit before it deploys. It ends by printing what the repository's pipeline needs for later deploys. It creates no pipeline and stores no credential in the repository. `provision` runs setup with the `emdash` that `@emdash-cms/fleet` depends on, and stops when the project, or a `repo` site's template, was built with another `emdash` release.
- `reconcile` finishes the provisioning of a `shared` site that stopped, reports a site whose schedule or custom domain is missing, and lists resources that no entry names. `--abandon <key>` deletes the resources of a site nobody has signed in to yet, after a confirmation. `--restore` brings a removed site back.
- `deploy` deploys the shared project's existing build to the selected `shared` sites in waves. For each site it checks that the database found by name is the one the site runs on, applies the build's pending core migrations, deploys, and waits until the site's health route reports the build's version and the new deployment. A site that runs on another database isn't deployed until the run gets `--accept-database <id>`.
- `update` opens an update pull request in the repository of each selected `repo` site, in waves, and waits until each site reports the new EmDash version. `--no-wait` opens the pull requests and exits.
- `remove <key>` takes a site out of service and keeps its data. It exports the site, records the removal in the site's database, detaches the custom domain and removes the schedule. The site's storage and its deployment stay.
- `adopt <key>` checks the entry of a site that already exists and changes nothing.

`--site <key>`, `--group <name>` and `--all` select the sites that `status`, `reconcile`, `deploy` and `update` work on, and `--json` prints a command's result as JSON. `provision` and `deploy` take `--dry-run`, which changes nothing and prints what the command would do. `provision` and `remove` skip what is already done, so a run that stopped continues when the command runs again.

When the provider names the npm package it comes from, as the Cloudflare provider does, `provision` and `deploy` stop unless the project has the same version of that package installed.

#### Requirements and credentials

The tool needs Node.js 22.18 or later, because it loads the TypeScript config through Node.js's type stripping.

The provider's and the repository host's tokens come from environment variables. The command also reads variables from `.env` and `.env.local` beside `fleet.config.ts`, or from the files named with `--env-file`, and stops when Git tracks one of those files. A site's own EmDash token, which `status` and `remove` use, comes from `emdash login` or from the variable that the entry's `tokenEnv` names.

`github()` is the repository host for github.com and reads its token from `GITHUB_TOKEN`. A repository that `provision` creates there is private. For a new site, `provision` stops at a repository that exists already, until you pass `--accept-repository`. `git()` handles any other Git server: `update` pushes the branch and prints where to open the pull request. For `provision` the repository has to exist, be empty and be private, which `git()` can't check for you.

#### Code that runs on your machine

`update`, and `provision` for a `repo` site, install and run code from the site's repository or template on the machine that runs the command. `update` runs that code in a reduced environment without the fleet's tokens, and so do the install and the build of `provision`. `--pass-env <name>` passes one variable on to them, such as a private registry's token. `provision` then runs `emdash migrate` and the deploy tool from the same checkout with the provider's token. The reduced environment isn't isolation: the code runs as the operator's user, so use these commands only with repositories and templates whose code you would run in your own CI.

#### Exit codes

| Code | Meaning                                                                                                                     |
| ---- | --------------------------------------------------------------------------------------------------------------------------- |
| 0    | Every site the command worked on reached the target state.                                                                  |
| 1    | At least one site failed. For `status`: a site didn't answer, didn't answer as EmDash, or didn't report its newest version. |
| 2    | The command stopped before it changed anything, for example at a config that doesn't load or a missing credential.          |
| 3    | No site failed, and at least one waits for a person, such as a sign-in link that wasn't printed or an open pull request.    |

#### Providers and repository hosts

A provider implements the exported `FleetProvider` interface for a platform, and a repository host implements `RepositoryHost` for a Git host. `@emdash-cms/fleet/conformance` exports the test suites both have to pass, a local test provider and a local test host. `@emdash-cms/cloudflare/fleet` is the provider for Cloudflare.
