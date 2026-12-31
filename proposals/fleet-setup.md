---
title: Set up a fleet with emdash-fleet init
type: rfc
status: proposed
authors:
  - Daniel Mueller (@danielmlr)
champion: Daniel Mueller (@danielmlr)
sponsor: Daniel Mueller (@danielmlr)
discussions:
  - https://github.com/emdash-cms/emdash/discussions/139
initiative: https://github.com/emdash-cms/emdash/issues/5544
created: 2026-12-23
---

# Set up a fleet with emdash-fleet init

## Summary

`emdash-fleet init` is a short wizard in the terminal. It asks for the fleet's name and its first site, helps the operator sign in to Cloudflare and, when a site has its own repository, to GitHub, checks what that sign-in reaches, and writes `fleet.config.ts`.

At a terminal, `emdash-fleet` can also work with a sign-in instead of a token. For Cloudflare that is a Wrangler profile that `init` creates for the fleet, with only the scopes the tool needs. For GitHub it is the operator's GitHub CLI sign-in. The tool still stores no Cloudflare or GitHub token. CI jobs and programs that call the library keep passing tokens in variables, and never use a person's sign-in.

This amends [Run many sites from one place with emdash fleet](fleet-tooling.md), which says that the tool never writes `fleet.config.ts` and that every credential is an environment variable.

## Problem and user case

Before the first `provision`, an operator writes `fleet.config.ts` by hand, looks up an account ID, creates a Cloudflare token with the permissions that the guide lists, puts it into a `.env` file, and does the same on GitHub for sites with their own repository. A mistake in any of these shows up later, as an error from a command that was meant to create a site.

Someone who has set up an EmDash site already knows a wizard for this: the admin asks for the site, then the account, then the sign-in. The CLIs `emdash-plugin init`, `create-emdash` and `upgrade-emdash` ask their questions with the same prompt library.

Two kinds of operators run a fleet, and they need different things:

- **An agency** sets up a fleet once, at a terminal. Several people may work with it afterwards, and CI runs the regular commands.
- **A SaaS** creates sites from its own database, in a job nobody watches. It has no use for a wizard, and it must never act with the sign-in of whoever last used that machine.

## Example

### An agency

The operator installs the packages in the private repository that holds the shared project, here in `./site`, and starts the wizard:

```bash
npm install --save-dev @emdash-cms/fleet @emdash-cms/cloudflare wrangler
npx emdash-fleet init
```

```txt
┌  Set up your fleet
│
◇  Step 1 of 3: Your fleet and its first site
◇  Fleet name
│  example-agency
│
│  Now one site to start with. You add the others to fleet.config.ts later,
│  so you won't be asked for them here.
│
◇  Short name for this site, used in commands and resource names
│  bakery
◇  URL of this site
│  https://bakery.example.com
◇  Is this site already running?
│  No, it's new
◇  How is this site built?
│  From a project it shares with other sites
◇  Where is the project?
│  ./site
│
◇  Step 2 of 3: Cloudflare
◇  Not signed in to Cloudflare
◇  How do you want to sign in to Cloudflare?
│  Sign in with Wrangler
●  On Cloudflare's page, choose only the account that holds the sites, then authorize.
●  Signed in. You can skip `wrangler auth activate`: the fleet commands find this profile by themselves.
◇  Using your Wrangler profile emdash-fleet-example-agency
◇  Which Cloudflare account holds the sites?
│  Example Agency
◇  Can read Workers, D1, R2 and KV
│
◇  Step 3 of 3: GitHub
●  Not needed: no site has a repository of its own.
│
◆  Wrote fleet.config.ts
│
◇  Next steps
│  Build the project in ./site, then create the site:
│  npx emdash-fleet provision bakery --admin <email>
│
│  More sites? Add each one under `sites` in fleet.config.ts.
│
◇  Will CI run these commands too? It needs an API token of its own.
│  Not now
│
│  You can do it later:
│  https://docs.emdashcms.com/deployment/fleet/#create-the-cloudflare-token
│
└  Setup is done. bakery doesn't exist yet: follow the next steps above
```

`provision` then works without a token in a file, and says on stderr whose sign-in it uses:

```txt
Cloudflare: using your Wrangler profile emdash-fleet-example-agency (CLOUDFLARE_API_TOKEN isn't set)
```

The operator commits `fleet.config.ts`. For CI, a Super Administrator of the Cloudflare account, or a member who may create API tokens for it, creates an [account API token](https://developers.cloudflare.com/fundamentals/api/get-started/account-owned-tokens/), which belongs to the account and keeps working when a person leaves. It becomes the CI secret `CLOUDFLARE_API_TOKEN`, and CI runs `deploy`, `status` and `provision` with it.

### A SaaS

A job builds the site list from the SaaS's own database and calls the library. It runs no wizard and reads no config file:

```ts
import { cloudflare } from "@emdash-cms/cloudflare/fleet";
import { provision, resolveFleetConfig } from "@emdash-cms/fleet";

const fleet = resolveFleetConfig(
	{
		name: "example-saas",
		provider: cloudflare({ accountId: process.env.CLOUDFLARE_ACCOUNT_ID! }),
		defaults: { layout: "shared", project: "./site" },
		sites: Object.fromEntries(customers.map(({ key, url }) => [key, { url }])),
	},
	"/srv/fleet/fleet.config.ts",
);

const result = await provision(fleet, "bakery", {
	admin: "owner@bakery.example.com",
	env: { CLOUDFLARE_API_TOKEN: process.env.CLOUDFLARE_API_TOKEN },
});
```

## Goals

- Once the packages are installed, one command gets an operator to a config that loads and a checked sign-in.
- The wizard's order, wording and prompts are familiar from EmDash's own setup and its other CLIs.
- An operator can run the fleet commands at a terminal without creating a token or keeping one in a file.
- A job without a terminal behaves as it does today: it uses the variables it was given or it stops.
- The tool says which credential it uses, and never prints or stores a Cloudflare or GitHub token.

## Non-goals

- A wizard for creating the first site. `init` ends by naming the next command: `provision` for a new site, `adopt` for one that is already running.
- Adding sites to an existing `fleet.config.ts`. The file is the operator's code and can compute its sites, so the tool doesn't edit it.
- Creating tokens or CI secrets. The wizard links to a pre-filled form, and a person creates the token.
- An OAuth client, a token store or a keychain integration of the tool's own.
- A wizard for other providers. For now, `init` writes configs for Cloudflare only.
- Sign-ins for GitLab, Gitea and Forgejo. Their hosts keep reading a variable.
- A Workers for Platforms provider, which stays the planned path that the fleet RFC describes.

## Detailed design

### The wizard

`emdash-fleet init` has three steps, which ask for everything the config needs. Then the wizard writes the config once, so cancelling before that leaves no new file behind and an existing one as it was. Only the question about CI comes after the config is written.

1. **Your fleet and its first site:** the fleet's name, the first site's key and URL, whether it is already running, and its layout. The prompt calls the key a short name and says where it is used. Before the site's questions, the wizard says that it asks for one site only and where the others go, and the next steps repeat it. A `shared` site then needs its project directory, a `repo` site its repository's URL. The prompts apply the rules that the config itself has.
2. **Cloudflare:** looks for a credential in the order under [Where a credential comes from](#where-a-credential-comes-from) and says which one it found. Without one, the operator chooses between signing in with Wrangler, creating an API token, and doing it later. Then the wizard sets the account. When the credential reaches more than one account, the operator always chooses. The list shows each account's name and ID, because two accounts can have the same name, and replaces control characters in a name, as the tool's other output does. The sign-in comes from `@emdash-cms/cloudflare`. When that package isn't installed for the config's directory, this step asks only for the account ID.
3. **GitHub:** the same for the GitHub CLI, only when the site has its own repository. Otherwise the step says that it isn't needed, so the count is always the same. For now, the wizard and `--repository` accept only a repository on github.com. For another Git server, the message says to add the site and its host under `repositoryHosts` to the config by hand, and links to the guide.

After the last step, the wizard writes the config, prints the next command, and, when the operator used a sign-in, offers Cloudflare's form for an account API token for CI, with the account and the permissions filled in. It reminds the operator to limit the token to the sites' domains and to set an expiry, because the form starts with all domains and no expiry. For a new site the next command is `provision`, and the wizard says so when the project directory doesn't exist yet. A new `repo` site also needs a template, so the next steps say to add `template` to its entry first. For a running site it is `adopt`, which changes nothing, with a note to name the Worker and database under `resources` when they don't have the derived names. Whether the site is already running isn't written to the config, so there is no flag for it. When the packages that the config imports aren't installed for its directory, the next steps start with the install command.

For the API token, the wizard offers Cloudflare's [pre-filled form](https://developers.cloudflare.com/fundamentals/api/how-to/account-owned-token-template/): the operator opens it in the default browser, or copies the link for a different browser or profile. It prints the long link only when opening or copying fails. Then it prints the line for the `.env` file, says to keep that file out of Git, waits, and looks again. The operator pastes the token into the file, never into the wizard.

The Cloudflare check sends read requests only: it lists Workers, databases, buckets, KV namespaces and zones in the chosen account, and warns when no zone covers the site's hostname. It can't show that the credential may also write, so the wizard says what it read and doesn't promise more. A failed check doesn't stop the wizard. The config is still correct, and the last line says that a sign-in is missing or incomplete.

When `fleet.config.ts` exists, `init` asks first. By default it keeps the file, and checks the Cloudflare and GitHub sign-in for the account and the hosts that the file names. A second person who clones the agency's repository runs `init` for this. The operator can also have the file replaced.

### Without prompts

As in `emdash-plugin init`, a flag is a final answer and skips its prompt, and there are no prompts with `--yes` or without a terminal. The same applies to `--json` and to a set `CI` variable.

| Flag              | Answers                                        |
| ----------------- | ---------------------------------------------- |
| `--name`          | The fleet's name                               |
| `--site`, `--url` | The first site's key and URL                   |
| `--layout`        | `shared` or `repo`                             |
| `--project`       | The project directory of a `shared` site       |
| `--repository`    | The repository of a `repo` site                |
| `--account-id`    | The Cloudflare account                         |
| `--config`        | Where to write the config, as in every command |

Without prompts, `init` needs all the flags for its layout, writes the file, and neither starts a sign-in nor sends a request. It stops with exit code 2 and changes nothing when a flag is missing or wrong, or when the config exists. Exit code 0 means that the file was written, or that the operator kept it or cancelled.

### Where a credential comes from

For the Cloudflare token and the GitHub token, the CLI looks in this order and takes the first it finds:

1. The process environment.
2. The env files, as today: `.env` and `.env.local` beside the config, or the files that `--env-file` names. A later file wins over an earlier one, so `.env.local` wins over `.env`.
3. The sign-in of the vendor's CLI, but only when stdin and stderr are a terminal, `CI` isn't set, and `--json` wasn't passed.

A variable that is set but empty stops the command, as it does today. It never falls through to the sign-in, because an empty variable is what a CI job gets for a secret it can't read.

Each command that uses a credential prints one line on stderr that names where it came from. `status` follows the same order, so its columns for migrations and removed sites also appear for an operator who is only signed in.

Only the CLI looks for a sign-in. The library's functions read `options.env`, as they do today, and never start Wrangler or the GitHub CLI for a token.

### The Cloudflare sign-in

The provider runs `wrangler auth token --json`, which Cloudflare [documents](https://developers.cloudflare.com/workers/wrangler/commands/general/#auth-token) "for use with other tools and scripts".

- **Which Wrangler:** the one installed for the config's directory. The tool never downloads one. Without it, the wizard doesn't offer the sign-in and names the package to install.
- **Which sign-in:** an [authentication profile](https://developers.cloudflare.com/workers/wrangler/profiles/) of the fleet's own, never the operator's default `wrangler login`. Its name derives from the fleet's name, such as `emdash-fleet-example-agency`, and the tool names it in the call with `--profile`. Cloudflare's profiles page says that the `auth` commands don't support that flag. Wrangler 4.177.0 lists it in the help of `auth token` and used it in tests: it returned the named profile's token, and nothing when only the default sign-in existed. An agency with a Cloudflare account per customer has one config and one profile for each.
- **Which scopes:** `init` creates the profile with `wrangler auth create <profile> --scopes`, and Cloudflare's page asks the operator to accept them: `account:read`, `user:read`, `workers:write`, `workers_scripts:write`, `workers_routes:write`, `workers_kv:write`, `d1:write` and `zone:read`. Wrangler adds `offline_access`, which it needs to renew the sign-in. Its list names no scope for R2, but in a test a sign-in with these scopes could also create and delete a bucket and its objects.
- **What the operator sees:** Wrangler's output is visible while the operator signs in, without its banner and notices (`WRANGLER_HIDE_BANNER`). Afterwards the wizard says that the `wrangler auth activate` step that Wrangler suggests isn't needed.
- **What counts:** only an answer of the type `oauth`. Wrangler also returns an API token or a global API key that it finds in the environment or in a `.env` file, so the tool starts it without those variables and ignores such an answer.
- **How it's used:** in memory for one run, and handed to Wrangler, the Cloudflare CLI and `emdash migrate` as `CLOUDFLARE_API_TOKEN`, as a token from a variable is.

The Cloudflare CLI, `cf`, keeps a sign-in of its own and has no command that prints its token. So the wizard's sign-in is a separate one, even for an operator who already ran `cf auth login`. Its users have [asked for one](https://github.com/cloudflare/cf/discussions/715). If `cf` gains such a command, the provider can ask it first, and Wrangler becomes the fallback.

### The account

The config's `accountId` decides the account, whatever the credential could reach. The provider names it in its requests and passes it to the tools it starts, and Cloudflare refuses a sign-in that has no access to it. A sign-in that reaches several accounts gives no such protection against a wrong `accountId`, which is why the wizard asks instead of guessing. Cloudflare's page lets the operator limit the sign-in to single accounts, so the wizard says before it opens the page to choose only the one that holds the sites.

### A token that expires during a run

A sign-in's token is short-lived: in a test it was valid for 60 minutes. Wrangler renews it only once it has expired, and `wrangler auth token` doesn't say when that is, so the tool can't renew it ahead of time. Instead:

- The tool asks for the token when a run starts, and again before it starts a tool that gets the token, such as `emdash migrate` or a deploy.
- When Cloudflare refuses the token of a sign-in with HTTP 401, the tool asks Wrangler once more. It goes by the status, because Cloudflare returns error code 10000 for an expired token and also, with HTTP 403, for an account the token can't reach. If it gets another token, it repeats the request once. If not, the command stops and says to sign in again.
- Sites in a wave share one lookup, so two renewals never run at the same time.
- A process that is already running keeps the token it started with. If that token expires, the process fails, the site fails with it, and running the command again continues from the first missing step. `emdash migrate` on D1 is the exception: the request that releases the migration lock is refused too, so the lock can stay held. Someone then has to release it or take it over, as after a rate limit during **migrate** in the fleet RFC.

Every token the tool has held in a run is redacted from its output, not only the current one.

### The GitHub sign-in

The GitHub host runs `gh auth token --hostname github.com`, without `GH_TOKEN` and `GITHUB_TOKEN` in its environment, because the GitHub CLI prints those before its own sign-in. The token goes to the GitHub API and to Git's credential helper, as `GITHUB_TOKEN` does today.

Since [version 2.108.0](https://github.com/cli/cli/releases/tag/v2.108.0), the GitHub CLI by default signs people in with a token that expires, and `gh auth token` renews it when needed. So the tool asks for this token again at the same points as for Cloudflare's, also after an HTTP 401. It lets a `gh auth token` that it started finish, because the GitHub CLI warns that an interrupted renewal can lose the sign-in.

A template that contains workflow files needs the `workflow` scope, which a GitHub CLI sign-in can lack. The wizard reads the token's scopes from GitHub's response. When `workflow` is missing, it prints `gh auth refresh --scopes workflow`.

### Interfaces

A provider and a repository host can each offer a sign-in. Both fields are optional, so existing providers and hosts stay valid. The tool calls `login()` on the provider or host as the config holds it, without a run's context, because there's no credential yet. `login()` can't rely on the account either: `init` signs in before it knows one. Listing the accounts, checking the access and building the token link are part of the wizard itself, which supports only Cloudflare for now. The provider contract doesn't grow for them. To check the sign-in for an existing config, the wizard has to know the account, so the provider that `cloudflare()` returns gets a readable `accountId`.

```ts
interface VendorLogin {
	/** The variable the token stands in for, one of `credentialEnv`. */
	readonly variable: string;
	/** What the tool calls it on stderr, such as `Wrangler profile emdash-fleet-example-agency`. */
	readonly label: string;
	/** The current token, or undefined when nobody is signed in. */
	token(): Promise<string | undefined>;
	/** Starts the vendor's own sign-in. Only `init` calls it. */
	signIn(): Promise<boolean>;
}

interface FleetProvider {
	login?(context: { fleetDir: string; fleetName: string }): VendorLogin;
}

interface RepositoryHost {
	login?(context: { fleetDir: string }): VendorLogin;
}
```

The run options and both contexts gain one optional function, which the CLI passes when the credential came from a sign-in:

```ts
/** The current value of a credential variable, asked for again. */
renewCredential?: (variable: string) => Promise<string | undefined>;
```

At the start of a run, `env` holds the sign-in's token under the credential's variable. Without `renewCredential`, a provider uses that value for the whole run, as today. A SaaS that rotates its tokens can pass one too.

### Running a fleet from a SaaS

The library needs nothing new for this. The guide gains a section with the example above and these limits, which come from the fleet RFC and Cloudflare's docs:

- **500 Workers per account** on Workers Paid, so at most 500 sites. More need another account and another config, or a higher limit from Cloudflare.
- **100 custom domains per zone.** Customers who bring their own domain need its zone in the same account.
- **About 620 API requests for a new site, against 1,200 per five minutes.** Two new sites within five minutes can go over the limit, and Cloudflare then refuses every API call for the next five. So the job waits five minutes between two sites, and a sign-up form queues it and doesn't wait for it.
- **Builds need a machine.** `provision` and `deploy` start the project's deploy tool, so the job runs in CI or a container, not in a Worker.

## Compatibility and migration

Everything is additive, and no config or CI job changes. A command that has its tokens in variables or env files behaves as before, apart from the line on stderr that names the source.

Two cases change, both at a terminal, when the operator signed in to Cloudflare for this fleet through `init` or is signed in to the GitHub CLI:

- A command that needs a token and has none used to stop with `CREDENTIAL_MISSING`. It now runs.
- A command that works without a token but does more with one, such as `status`, now does the part that needs it.

The line on stderr says so in both cases.

This proposal follows the first release of `@emdash-cms/fleet`.

In [fleet-tooling.md](fleet-tooling.md), this pull request changes the sentences about writing the config, the sources of a credential, where the Cloudflare token stays, what `status` and `update` do without a token, what the output redacts, and the provider and repository host contracts.

## Security and privacy

- **A sign-in reaches more than a token.** The fleet's profile leaves out most of what `wrangler login` asks for by default, billing included. But it can't be limited to single Workers or zones, and it acts as the person, in every account they allowed. A token made for the fleet can be limited to one account, its products and its zones, so the guide recommends one for regular work and for every job.
- **The GitHub CLI's browser sign-in can't be narrowed.** It always has the `repo` scope, so its token reaches every repository that the person can change. The fine-grained token that the fleet RFC describes has only the permissions the tool needs, and for `update` it can be limited to the sites' repositories. For a repository that `provision` creates, it has to cover all of the owner's repositories, because one that doesn't exist yet can't be selected.
- **The tool copies no token to disk.** Wrangler stores its sign-in in a plain text file by default, and encrypts it with a key from the system's keychain after `wrangler auth keyring enable`. The wizard mentions that option. `wrangler auth delete` with the profile's name signs the profile out and removes it.
- **Code on the same machine can use the sign-in.** `update` runs the install scripts of each site's repository as the operator. They don't get the tool's tokens, but they can read the operator's files and start Wrangler themselves. This is already so for anyone who is signed in, and the fleet RFC names the same limit. An operator who updates repositories that others can push to runs `update` in CI, without a sign-in on that machine.
- **No unattended use.** The terminal and `CI` checks, and the rule for empty variables, keep a job from acting as a person.
- **The wizard never asks for a token,** so none ends up in the terminal's history or in a recording.

## Performance

Asking Wrangler or the GitHub CLI for a token starts one process per lookup, and only when no variable holds one. Page requests don't change.

Requests with a sign-in count toward the person's own API limit, which the Cloudflare dashboard shares. Cloudflare lists the limit of 1,200 requests per five minutes per user or account token.

## Failure handling

- **Wrangler or the GitHub CLI isn't installed, isn't signed in, or prints something else:** the command stops with `CREDENTIAL_MISSING`, as today. The message names the variable and `emdash-fleet init`.
- **The sign-in was started and not finished:** the wizard says so and asks again.
- **The credential can't reach the account:** the wizard names each product that refused, with the HTTP status, and writes the config. A later command stops with Cloudflare's error.
- **The config appears while the wizard runs:** the write fails, and the file stays as it is.

## Verification

- Wizard tests in a pseudo-terminal with a stub Wrangler, a stub GitHub CLI and a local API: both layouts, one and several accounts, a refused product, an existing config that is kept and one that is replaced, a missing Cloudflare package, and cancelling at each prompt, which leaves no new file until the config is written.
- Tests without a terminal: complete flags write a config that `loadFleetConfig` accepts, a missing flag, a repository that isn't on github.com and an existing config stop with exit code 2, and no process is started.
- Credential tests: the order of the sources, a default Wrangler sign-in without the fleet's profile, which isn't used, a variable that is set but empty, `CI`, `--json` and piped stdin with a sign-in present, an answer that isn't `oauth`, and notices before Wrangler's JSON.
- Renewal tests, for Cloudflare and for GitHub, against a local API that refuses the first token: the request is repeated once with the new token, a second refusal stops the command, two sites share one lookup, and neither token appears in the output.
- The provider conformance suite with and without a `login`.
- By hand against a Cloudflare account: `init`, `provision`, `deploy` and `remove` with a sign-in only, and the same with an account API token.

## Rollout and implementation

1. `init` with tokens from the environment and the env files.
2. The Cloudflare and GitHub sign-ins, renewal, and the wizard's sign-in choices.
3. The guide: `init` as its first step, CI with an account API token, and the SaaS section.

Each slice is usable without the next.

## Alternatives

### Pre-filled token links only

The guide links to Cloudflare's and GitHub's token forms with the permissions filled in, and CI needs those links in any case. They leave the config, the account ID and the check to the operator, and a long-lived token in a file on each person's machine.

### An OAuth client of EmDash's own

Cloudflare lets developers [register OAuth clients](https://developers.cloudflare.com/fundamentals/oauth/create-an-oauth-client/), so the fleet tool could sign people in itself and ask only for the scopes it needs. The project would have to own that client and its verified domain, and the tool would have to store and renew tokens, which the fleet RFC avoids.

### Cloudflare's sign-in package

Wrangler and `cf` share the package `@cloudflare/workers-auth`. Its description says that it isn't intended for external use and can change without notice. `wrangler auth token` is a documented command.

### A command option for the token

An option such as `tokenCommand` could name any program that prints a token. A password manager's own runner already does that through the environment, for example `op run -- npx emdash-fleet deploy --all`.

### A separate feature plan for the wizard

The wizard alone would still change the fleet RFC's sentence about never writing the config, so it needs the same review.

## Drawbacks

- The tool depends on the output of two other CLIs. The notices that some Wrangler versions print before the JSON are an example of what can change.
- Cloudflare recommends `cf` over Wrangler, and EmDash's Cloudflare templates deploy with `cf`. An operator who never uses Wrangler has to sign in to it only for this.
- The easiest way to start still reaches more than a token made for the fleet. The wizard and the guide point to a limited token, and an operator can ignore that.
- Wrangler's profiles are experimental, and Cloudflare's docs don't cover `--profile` with `wrangler auth token`. If Cloudflare changes either, the sign-in stops working until the tool follows. Tokens from variables aren't affected.

## Open questions

- Does an account API token cover every step, custom domains included? Cloudflare's docs say that it does.
