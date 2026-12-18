# @emdash-cms/auth-atproto

## 0.2.56

### Patch Changes

- Updated dependencies []:
  - @emdash-cms/auth@1.8.1

## 0.2.55

### Patch Changes

- [#5388](https://github.com/emdash-cms/emdash/pull/5388) [`1e8c865`](https://github.com/emdash-cms/emdash/commit/1e8c865e9b6c3e69d36c6c7c16283c5491ffe914) Thanks [@ascorbic](https://github.com/ascorbic)! - Updates outbound HTTP requests made by the server so they follow one set of address, redirect and size rules. This covers:
  
  - plugin HTTP access
  - WordPress and seed imports
  - the plugin registry and marketplace
  - update checks
  - Turnstile verification
  - custom-domain checks
  - remote images
  - AT Protocol sign-in
  - the Cloudflare Images, Stream, D1, Access and preview integrations
  - the forms and AI Search plugins
  - the Bluesky embed
  
  #### Addresses
  
  URLs that come from content, plugins, publishers or other sites must reach a public address. Loopback, private, link-local and other non-public addresses are refused, as imports and plugin HTTP access already did.
  
  Names ending in `.localhost`, `.local` or `.internal` are now refused for these URLs even when they resolve to a public address. So are `localhost.localdomain`, `ip6-localhost` and `ip6-loopback`.
  
  URLs you configure yourself keep working on private and loopback addresses. These include a marketplace, a registry aggregator, an S3 or image endpoint, and a Cloudflare Access team domain.
  
  Under `astro dev`, AT Protocol sign-in and the Cloudflare preview source may also reach loopback addresses, so a local PDS keeps working.
  
  When the forms plugin cannot load a form definition in-process, it requests it from the site's configured origin (`siteUrl`, `EMDASH_SITE_URL` or `SITE_URL`). With no configured origin it uses the page's request URL, which must then reach a public address. Plugins can read the same origin with the new `getConfiguredSiteOrigin(locals)` from `emdash/plugin-utils`.
  
  #### Plugin host allowlists
  
  An `allowedHosts` entry now allows a host only when it is a hostname, an IP address, `*.` followed by a hostname, or `*`. A malformed entry matches no host instead of being reduced to a pattern; previously `*.` was read as `*` and allowed every host. This includes entries with a scheme, path, port or whitespace, and an empty entry. Manifests with such entries still load, and their valid entries keep working. To keep a host reachable, list it as a bare hostname, such as `api.example.com`. The same rule decides which image hosts a sandboxed plugin's Block Kit pages and widgets may load.
  
  #### Redirects
  
  - **Checks on every hop.** Every redirect target gets the same checks as the first URL.
  - **Fixed service hosts.** Requests to a fixed service host must stay on that host's origin when redirected. These are the npm registry, Turnstile, the Cloudflare API, the DNS-over-HTTPS resolver, the PLC directory and Bluesky's oEmbed endpoint.
  - **Credentials.** `Authorization`, `Cookie` and `Proxy-Authorization` are dropped when a redirect changes origin.
  - **Method changes.** A 303 response, or a 301 or 302 after a POST, continues as a GET without the body.
  
  #### Connections on Node.js
  
  On Node.js, a request to a public host connects only to the addresses that passed the checks. Another address is tried only when the connection could not be opened, never after the request was sent. Each address gets 10 seconds to connect.
  
  When Node.js sends `fetch` through a forward proxy, requests keep going through the proxy, with the address check before each request. This covers `NODE_USE_ENV_PROXY=1` or `--use-env-proxy` with `HTTPS_PROXY` or `HTTP_PROXY` set, and a proxy dispatcher installed with undici's `setGlobalDispatcher`.
  
  Hosts that `NO_PROXY` sends around the proxy are still checked, but the connection is not limited to the checked addresses. A global dispatcher that is a plain undici `Agent`, for example one with its own CA certificates, is not detected, and requests to public hosts open their own connections without its settings.
  
  Requests that did not check addresses before now use the operating system's DNS resolver for the check. These are AT Protocol sign-in, Stream uploads and the preview source. The others keep using DNS over HTTPS. Through a proxy, the operating system's answer is still checked, and a name that does not resolve locally is left for the proxy to resolve. On Cloudflare Workers, every address check is a DNS-over-HTTPS lookup: two subrequests per request and per redirect.
  
  #### Limits
  
  Requests that already had limits keep them. Requests that had none now get these defaults:
  
  | Limit                 | Default    |
  | --------------------- | ---------- |
  | Redirects followed    | 20         |
  | Response body size    | 1 GiB      |
  | Total time, with body | 15 minutes |
  
  These requests have their own limits:
  
  - **Imports:** at most 5 redirects, as before.
  - **Cloudflare Stream uploads:** no time limit, as before.
  - **Marketplace catalogue and download requests:** no time limit, as before. Marketplace install reports get the 15-minute default.
  
  On Node.js, a response whose `Content-Encoding` lists more than five codings is refused, as `fetch` refuses it.
  
  Plain `http://` URLs keep working wherever they worked before. No new configuration is needed.
  
  #### Package requirements
  
  `@emdash-cms/auth-atproto`, `@emdash-cms/plugin-forms`, `@emdash-cms/plugin-ai-search` and `@emdash-cms/plugin-embeds` now require `emdash` 1.8.0 or later. Upgrade `emdash` together with them.
- Updated dependencies [[`c1ddce4`](https://github.com/emdash-cms/emdash/commit/c1ddce466e18b586322ca79c3c65267463e7b9e4), [`42e2ba6`](https://github.com/emdash-cms/emdash/commit/42e2ba657be1c5b726de0c27c02cca38b43495d5)]:
  - @emdash-cms/auth@1.8.0

## 0.2.54

### Patch Changes

- Updated dependencies [[`42f4f7f`](https://github.com/emdash-cms/emdash/commit/42f4f7fe12eab98aeb9ef651cd0141a1c6295508)]:
  - @emdash-cms/auth@1.7.1

## 0.2.53

### Patch Changes

- [#5116](https://github.com/emdash-cms/emdash/pull/5116) [`723784e`](https://github.com/emdash-cms/emdash/commit/723784e69bcba07371515586c379e51aca559644) Thanks [@ascorbic](https://github.com/ascorbic)! - Fixes Atmosphere sign-in leaving records in the database that were never removed. An OAuth state now stops working 10 minutes after the sign-in starts, as intended, and scheduled cleanup deletes the states of sign-ins that were started and never finished. Before, every abandoned attempt left a row in `_plugin_storage` that stayed there.
  
  Atmosphere sign-in also no longer stores the access and refresh tokens it receives from an account's provider. They were written for every completed callback, including accounts the site then refused, and never used again. Scheduled cleanup deletes the token sets stored by earlier versions.
  
  The cleanup of existing rows needs `emdash` upgraded, and the 10-minute state expiry and the end of token storage need `@emdash-cms/auth-atproto` upgraded.
  
  Also fixes `/.well-known/atproto-client-metadata.json` using the host of the incoming request for `client_id` and `redirect_uris`. It now uses `siteUrl` (or `EMDASH_SITE_URL`), the same origin the login route sends to the account's provider, so sign-in no longer fails behind reverse proxies that forward a different `Host`.

- [#5104](https://github.com/emdash-cms/emdash/pull/5104) [`7ed8e09`](https://github.com/emdash-cms/emdash/commit/7ed8e0946e2d184bf398fd5fa0428f7f42ad26de) Thanks [@ascorbic](https://github.com/ascorbic)! - Fixes setup getting stuck when the first admin is created through GitHub, Google, Microsoft, or AT Protocol sign-in but linking the sign-in account fails partway through. Signing in again with the same account now finishes setup; any other account is still refused.
  
  `canSelfSignup`'s `createUser` function in `@emdash-cms/auth` now also receives the account being linked, as `createUser(user, account)`, and may return an existing user for `findOrCreateOAuthUser()` to link that account to.

- [#5093](https://github.com/emdash-cms/emdash/pull/5093) [`801bdac`](https://github.com/emdash-cms/emdash/commit/801bdacb48c34480958f3f1968a81ee29229d1ef) Thanks [@ascorbic](https://github.com/ascorbic)! - Fixes sign-in keeping the session ID the browser already had. Signing in with a passkey, magic link, OAuth, Atmosphere, an invite, signup, first-admin setup or external authentication now starts the session under a new ID and removes the previous one from the session store.

- [#5104](https://github.com/emdash-cms/emdash/pull/5104) [`7ed8e09`](https://github.com/emdash-cms/emdash/commit/7ed8e0946e2d184bf398fd5fa0428f7f42ad26de) Thanks [@ascorbic](https://github.com/ascorbic)! - Fixes first-admin creation so only one person becomes admin when several first sign-ins happen at the same moment.
  
  - **GitHub, Google, Microsoft, and AT Protocol sign-in during setup:** the first sign-in becomes admin. A sign-in that finishes at the same time is now refused with `signup_not_allowed` instead of creating a second admin. With AT Protocol, only the account that becomes admin receives the email entered in the setup wizard, so another account can no longer be linked to the admin by that email.
  - **Cloudflare Access:** when several people sign in to a new site at once, one becomes admin and the others get the role from their Access groups.
  
  While setup is still open, a sign-in from a new identity is refused once any user exists, matching the passkey setup step.
  
  `@emdash-cms/auth` adds an optional `createUser(user)` function to `canSelfSignup` results. When present, `findOrCreateOAuthUser()` calls it instead of `adapter.createUser()`. If it returns `null`, the sign-in is refused with `signup_not_allowed`.
  
  `@emdash-cms/auth-atproto` now requires `emdash` 1.7.0 or later.
- Updated dependencies [[`db3aa05`](https://github.com/emdash-cms/emdash/commit/db3aa05ade77c0653a07e9407c277bc9917aec11), [`91dfa31`](https://github.com/emdash-cms/emdash/commit/91dfa31364fd3e13f67c9cc826b6574c83792c71), [`7ed8e09`](https://github.com/emdash-cms/emdash/commit/7ed8e0946e2d184bf398fd5fa0428f7f42ad26de), [`7ed8e09`](https://github.com/emdash-cms/emdash/commit/7ed8e0946e2d184bf398fd5fa0428f7f42ad26de)]:
  - @emdash-cms/auth@1.7.0

## 0.2.52

### Patch Changes

- [#4805](https://github.com/emdash-cms/emdash/pull/4805) [`395d56c`](https://github.com/emdash-cms/emdash/commit/395d56c275bdbc27b84c650cd4cfda4b38ef9f83) Thanks [@emdash-autofix](https://github.com/apps/emdash-autofix)! - Fixes the Users page showing “Last Login: Never” after magic-link, OAuth (including AT Protocol), or external-provider sign-in. Successful sign-ins now record a login time independently of passkeys, while existing passkey login history remains visible. Previously unrecorded logins appear after the next sign-in; refreshing an existing session does not record a new login.
  
  EmDash migrates the database automatically. Existing standalone Kysely auth-adapter databases continue to report passkey history without requiring a schema change.
- Updated dependencies [[`6d0551b`](https://github.com/emdash-cms/emdash/commit/6d0551bdec7f776d3f77233f095342f3aefeb1ac), [`395d56c`](https://github.com/emdash-cms/emdash/commit/395d56c275bdbc27b84c650cd4cfda4b38ef9f83)]:
  - @emdash-cms/auth@1.6.0

## 0.2.51

### Patch Changes

- [#4713](https://github.com/emdash-cms/emdash/pull/4713) [`0719747`](https://github.com/emdash-cms/emdash/commit/0719747755934bcbb00d4f1ad69c40fb513f2884) Thanks [@emdash-autofix](https://github.com/apps/emdash-autofix)! - Fixes Atmosphere sign-in and setup forms ignoring the admin language by making their labels, buttons, setup description, and fallback error available for translation.
- Updated dependencies [[`7d48e95`](https://github.com/emdash-cms/emdash/commit/7d48e95c8b3b0d5f53a48ebbe5ee9f005035c610)]:
  - @emdash-cms/auth@1.5.0

## 0.2.50

### Patch Changes

- Updated dependencies []:
  - @emdash-cms/auth@1.4.0

## 0.2.49

### Patch Changes

- [#4013](https://github.com/emdash-cms/emdash/pull/4013) [`03409e6`](https://github.com/emdash-cms/emdash/commit/03409e67ee01a949a8c3ddc4948e10ebbef4f9a7) Thanks [@emdashbot](https://github.com/apps/emdashbot)! - Fixes the admin login page so the help text under a provider's `LoginForm` is no longer hard-coded to "Enter your handle to sign in." for every provider.
  
  Providers can now export an optional `loginHelp` string or component from their admin entry. When `loginHelp` is absent, the page falls back to a neutral "Continue with {label}." message.
  
  The built-in AT Protocol provider keeps its handle-specific prompt and translates it using the admin's active locale. It requires `@lingui/react` as a peer dependency; if your package manager does not install peers automatically, install a compatible Lingui 5 version alongside the provider.
- Updated dependencies []:
  - @emdash-cms/auth@1.3.1

## 0.2.48

### Patch Changes

- Updated dependencies [[`ae6c1a4`](https://github.com/emdash-cms/emdash/commit/ae6c1a40a911e3dd3cbb65ab1de9596d9685a6ae)]:
  - @emdash-cms/auth@1.3.0

## 0.2.47

### Patch Changes

- Updated dependencies [[`1e275ae`](https://github.com/emdash-cms/emdash/commit/1e275ae8b4f1a2766c2f29d2efa8d5a8492233d6)]:
  - @emdash-cms/auth@1.2.0

## 0.2.46

### Patch Changes

- Updated dependencies [[`5de3bdc`](https://github.com/emdash-cms/emdash/commit/5de3bdc4310f6bcca013f05002f05a61e208b2a4)]:
  - @emdash-cms/auth@1.1.0

## 0.2.45

### Patch Changes

- Updated dependencies [[`d274172`](https://github.com/emdash-cms/emdash/commit/d27417232e61bf85c1c613fecbe6875e1172af0d)]:
  - @emdash-cms/auth@1.0.1

## 0.2.45-rc.1

### Patch Changes

- Updated dependencies []:
  - @emdash-cms/auth@1.0.1-rc.1

## 0.2.45-rc.0

### Patch Changes

- Updated dependencies [[`d274172`](https://github.com/emdash-cms/emdash/commit/d27417232e61bf85c1c613fecbe6875e1172af0d), [`bc54886`](https://github.com/emdash-cms/emdash/commit/bc5488685c8a886e2375d066d7424ddf4aac9a78), [`0b4be2c`](https://github.com/emdash-cms/emdash/commit/0b4be2c8388744153a7a82814bfe91af09a1fcfd), [`0b4be2c`](https://github.com/emdash-cms/emdash/commit/0b4be2c8388744153a7a82814bfe91af09a1fcfd), [`0b4be2c`](https://github.com/emdash-cms/emdash/commit/0b4be2c8388744153a7a82814bfe91af09a1fcfd), [`0b4be2c`](https://github.com/emdash-cms/emdash/commit/0b4be2c8388744153a7a82814bfe91af09a1fcfd)]:
  - emdash@1.0.1-rc.0
  - @emdash-cms/auth@1.0.1-rc.0

## 0.2.44

### Patch Changes

- Updated dependencies [[`2410395`](https://github.com/emdash-cms/emdash/commit/24103953cc5873f76c36625b11251ac5864dca78)]:
  - @emdash-cms/auth@0.42.0

## 0.2.43

### Patch Changes

- Updated dependencies []:
  - @emdash-cms/auth@0.41.0

## 0.2.42

### Patch Changes

- Updated dependencies []:
  - @emdash-cms/auth@0.40.1

## 0.2.41

### Patch Changes

- Updated dependencies [[`973699a`](https://github.com/emdash-cms/emdash/commit/973699a1ea439876b43c8efa8093e39934a116de), [`5a9d822`](https://github.com/emdash-cms/emdash/commit/5a9d822fa68acb4a48b39ba01f85edf5c61d83d4), [`bf6b0a9`](https://github.com/emdash-cms/emdash/commit/bf6b0a9623076a5fbe2368602bca42317f96ad03), [`1796cd5`](https://github.com/emdash-cms/emdash/commit/1796cd508c2bd6456abe77b458f7d177093df754), [`20858ed`](https://github.com/emdash-cms/emdash/commit/20858edbad9d8beabc33c120783e3ed771146d9d)]:
  - @emdash-cms/auth@0.40.0

## 0.2.40

### Patch Changes

- Updated dependencies []:
  - @emdash-cms/auth@0.39.1

## 0.2.39

### Patch Changes

- Updated dependencies []:
  - @emdash-cms/auth@0.39.0

## 0.2.38

### Patch Changes

- Updated dependencies []:
  - @emdash-cms/auth@0.38.0

## 0.2.37

### Patch Changes

- Updated dependencies [[`ecdba4d`](https://github.com/emdash-cms/emdash/commit/ecdba4d1338447e1a267a3498764f9a1de2a0636), [`b8873c7`](https://github.com/emdash-cms/emdash/commit/b8873c7bd1b1755010bcb46e4511eebccba2b48a)]:
  - @emdash-cms/auth@0.37.0

## 0.2.36

### Patch Changes

- Updated dependencies []:
  - @emdash-cms/auth@0.36.0

## 0.2.35

### Patch Changes

- Updated dependencies []:
  - @emdash-cms/auth@0.35.0

## 0.2.34

### Patch Changes

- Updated dependencies []:
  - @emdash-cms/auth@0.34.0

## 0.2.33

### Patch Changes

- Updated dependencies []:
  - @emdash-cms/auth@0.33.0

## 0.2.32

### Patch Changes

- Updated dependencies []:
  - @emdash-cms/auth@0.32.0

## 0.2.31

### Patch Changes

- Updated dependencies []:
  - @emdash-cms/auth@0.31.1

## 0.2.30

### Patch Changes

- Updated dependencies []:
  - @emdash-cms/auth@0.31.0

## 0.2.29

### Patch Changes

- Updated dependencies [[`82827d3`](https://github.com/emdash-cms/emdash/commit/82827d3f8ffdaa4fae688b89cdcc139aa6c25810), [`4c57ee2`](https://github.com/emdash-cms/emdash/commit/4c57ee216f242ef163ae269ec6ff6abfba716e6f), [`e52dea9`](https://github.com/emdash-cms/emdash/commit/e52dea9b72b043d62348f8d01eefade2ce66484c)]:
  - @emdash-cms/auth@0.30.0

## 0.2.28

### Patch Changes

- Updated dependencies []:
  - @emdash-cms/auth@0.29.0

## 0.2.27

### Patch Changes

- Updated dependencies []:
  - @emdash-cms/auth@0.28.1

## 0.2.26

### Patch Changes

- Updated dependencies []:
  - @emdash-cms/auth@0.28.0

## 0.2.25

### Patch Changes

- Updated dependencies []:
  - @emdash-cms/auth@0.27.0

## 0.2.24

### Patch Changes

- Updated dependencies []:
  - @emdash-cms/auth@0.26.0

## 0.2.23

### Patch Changes

- Updated dependencies []:
  - @emdash-cms/auth@0.25.1

## 0.2.22

### Patch Changes

- Updated dependencies []:
  - @emdash-cms/auth@0.25.0

## 0.2.21

### Patch Changes

- Updated dependencies []:
  - @emdash-cms/auth@0.24.1

## 0.2.20

### Patch Changes

- Updated dependencies []:
  - @emdash-cms/auth@0.24.0

## 0.2.19

### Patch Changes

- Updated dependencies []:
  - @emdash-cms/auth@0.23.0

## 0.2.18

### Patch Changes

- Updated dependencies []:
  - @emdash-cms/auth@0.22.0

## 0.2.17

### Patch Changes

- Updated dependencies []:
  - @emdash-cms/auth@0.21.0

## 0.2.16

### Patch Changes

- [#1447](https://github.com/emdash-cms/emdash/pull/1447) [`141aa11`](https://github.com/emdash-cms/emdash/commit/141aa11213206d9ea5e14d1f1cd75c07cfacae7b) Thanks [@ascorbic](https://github.com/ascorbic)! - Fixes `@atcute` peer dependency warnings on install ([#1435](https://github.com/emdash-cms/emdash/issues/1435))

  Installing EmDash pulled in mismatched `@atcute` package versions, so `pnpm install` / `npm install` reported unmet peer warnings for `@atcute/identity` and `@atcute/lexicons`. The bundled `@atcute` dependencies are now aligned on v2 and installs are clean. If your project also depends on `@atcute` packages directly, note they have moved to v2 (`@atcute/client` 5, `@atcute/lexicons` 2, `@atcute/atproto` 4, `@atcute/oauth-node-client` 2).

- Updated dependencies []:
  - @emdash-cms/auth@0.20.0

## 0.2.15

### Patch Changes

- Updated dependencies []:
  - @emdash-cms/auth@0.19.0

## 0.2.14

### Patch Changes

- Updated dependencies []:
  - @emdash-cms/auth@0.18.0

## 0.2.13

### Patch Changes

- Updated dependencies []:
  - @emdash-cms/auth@0.17.2

## 0.2.12

### Patch Changes

- Updated dependencies []:
  - @emdash-cms/auth@0.17.1

## 0.2.11

### Patch Changes

- Updated dependencies []:
  - @emdash-cms/auth@0.17.0

## 0.2.10

### Patch Changes

- Updated dependencies []:
  - @emdash-cms/auth@0.16.1

## 0.2.9

### Patch Changes

- Updated dependencies []:
  - @emdash-cms/auth@0.16.0

## 0.2.8

### Patch Changes

- [#1177](https://github.com/emdash-cms/emdash/pull/1177) [`b9cc08e`](https://github.com/emdash-cms/emdash/commit/b9cc08e7556ccdbcbbcea6d3c06cae6abef18766) Thanks [@ascorbic](https://github.com/ascorbic)! - Bumps `@cloudflare/kumo` from 1.16 to 2.3. Two internal call sites picked up breaking API changes from Kumo 2.0: `Collapsible` is now a compound component (`Collapsible.Root` / `.DefaultTrigger` / `.DefaultPanel` instead of `<Collapsible label=...>`), used by the accordion block; and `ChartPalette.color()` was renamed to `ChartPalette.categorical()` in the chart block. No public API changes -- consumers see identical behaviour. Tests in `@emdash-cms/admin` that asserted on `Button`'s native `title` attribute now read `aria-label` instead, because Kumo 2 wraps `<Button title>` in a Tooltip popup rather than setting the DOM attribute.

- [#1139](https://github.com/emdash-cms/emdash/pull/1139) [`88f544d`](https://github.com/emdash-cms/emdash/commit/88f544db4b8e2f30060a3b4d670ff72aa8760d61) Thanks [@ask-bonk](https://github.com/apps/ask-bonk)! - Upgrades `kysely` to `^0.29.0` (was `^0.27.0`) to resolve three high-severity advisories fixed in `>=0.28.17`:
  - GHSA-wmrf-hv6w-mr66 – SQL injection via unsanitized JSON path keys
  - GHSA-pv5w-4p9q-p3v2 – JSON-path traversal injection via `JSONPathBuilder.key()` / `.at()`
  - GHSA-8cpq-38p9-67gx – MySQL SQL injection via `sql.lit(string)`

  Also updates import paths for `Migrator` and `Migration` types to `kysely/migration` to comply with kysely 0.29 export changes.

- Updated dependencies [[`02ed8ba`](https://github.com/emdash-cms/emdash/commit/02ed8ba32ef1f4301d84465b934430eee08eef74), [`11b3001`](https://github.com/emdash-cms/emdash/commit/11b300100e066c6b3463070a9b65fba868f37e9b), [`fae97ee`](https://github.com/emdash-cms/emdash/commit/fae97ee5465934365864557e9fa3ee8754cfd49c), [`88f544d`](https://github.com/emdash-cms/emdash/commit/88f544db4b8e2f30060a3b4d670ff72aa8760d61), [`9a30607`](https://github.com/emdash-cms/emdash/commit/9a30607791a2f27473b1d2fe7700291e0be1ea1c), [`d0ff94b`](https://github.com/emdash-cms/emdash/commit/d0ff94bd476e7fd4b5d18c94904cfb5c071fea92)]:
  - emdash@0.15.0
  - @emdash-cms/auth@0.15.0

## 0.2.7

### Patch Changes

- Updated dependencies [[`cf85941`](https://github.com/emdash-cms/emdash/commit/cf85941c1c631d355ca4df216e790ecf75420bbe), [`cf85941`](https://github.com/emdash-cms/emdash/commit/cf85941c1c631d355ca4df216e790ecf75420bbe), [`3756168`](https://github.com/emdash-cms/emdash/commit/37561682224447c7280648dc770ab408afc4186a)]:
  - emdash@0.14.0
  - @emdash-cms/auth@0.14.0

## 0.2.6

### Patch Changes

- Updated dependencies [[`6e62b90`](https://github.com/emdash-cms/emdash/commit/6e62b90e14615a2012a5885849e6b1d1062e7c0b), [`c0ce915`](https://github.com/emdash-cms/emdash/commit/c0ce915c555b8658245d465255e2ec89b361c57f), [`23597d0`](https://github.com/emdash-cms/emdash/commit/23597d017360673cf95eee8e5d24c873137fc215), [`883b75b`](https://github.com/emdash-cms/emdash/commit/883b75b992854a4e339d3896bbd73bec36180b9b), [`05440b1`](https://github.com/emdash-cms/emdash/commit/05440b11ef5df609ad7f800143fa96019da22101), [`94fb50b`](https://github.com/emdash-cms/emdash/commit/94fb50b0338d21037a6623de7f350a1621b1b811), [`0d5843f`](https://github.com/emdash-cms/emdash/commit/0d5843fc3378936667ab81c56001349198028ebb), [`0cd8c6d`](https://github.com/emdash-cms/emdash/commit/0cd8c6d4e0f0dc126d66f953afcfdc3d6201d00b), [`878a0b6`](https://github.com/emdash-cms/emdash/commit/878a0b689b9475e501f809d81d0fe494a040bfe4), [`121f173`](https://github.com/emdash-cms/emdash/commit/121f1735f06520468d1532efd9f9fba88ff5d295), [`f4a9711`](https://github.com/emdash-cms/emdash/commit/f4a9711d7e715b6f71129bf60665113052a52d60), [`dbaea9c`](https://github.com/emdash-cms/emdash/commit/dbaea9ccaef6ac48dda14b77c6b2adbe0dc0ff38), [`5681eb2`](https://github.com/emdash-cms/emdash/commit/5681eb2e43fbe57c535e5f828c1c8eba06b3eb89), [`ed917d9`](https://github.com/emdash-cms/emdash/commit/ed917d9d534751241dafb9126fd0beddbd5ed593), [`6e62b90`](https://github.com/emdash-cms/emdash/commit/6e62b90e14615a2012a5885849e6b1d1062e7c0b)]:
  - emdash@0.13.0
  - @emdash-cms/auth@0.13.0

## 0.2.5

### Patch Changes

- Updated dependencies [[`35791ff`](https://github.com/emdash-cms/emdash/commit/35791ff9f68c10c6d3ff15ee0ab407baef09c2aa), [`7b45cba`](https://github.com/emdash-cms/emdash/commit/7b45cba66143c3a75bbd880abff85303c1fd6072)]:
  - emdash@0.12.0
  - @emdash-cms/auth@0.12.0

## 0.2.4

### Patch Changes

- Updated dependencies [[`dc44989`](https://github.com/emdash-cms/emdash/commit/dc44989b263164625039525aa84e4a562f0a879f)]:
  - emdash@0.11.1
  - @emdash-cms/auth@0.11.1

## 0.2.3

### Patch Changes

- Updated dependencies [[`f8ee1ed`](https://github.com/emdash-cms/emdash/commit/f8ee1ed5e7b02b8905ebec82fb703e3061fe8161), [`27e6d58`](https://github.com/emdash-cms/emdash/commit/27e6d58ec1ba547ece4736ac0a87309812a95681), [`4c11017`](https://github.com/emdash-cms/emdash/commit/4c11017b833e4c009562b6063fd1fe281639f168), [`f1d4c0b`](https://github.com/emdash-cms/emdash/commit/f1d4c0bfc475ef947f0f4f00d171ab226f89dc6c), [`7c536e5`](https://github.com/emdash-cms/emdash/commit/7c536e59b005a79925dd0ecab46404d9d34196b8), [`d273e9a`](https://github.com/emdash-cms/emdash/commit/d273e9a3d3dff6e356bc17dd3e22d294e9635b03), [`514d32d`](https://github.com/emdash-cms/emdash/commit/514d32d97c11a56cd501f4a45a33524b31badd49), [`8116949`](https://github.com/emdash-cms/emdash/commit/8116949935d7b713ebcb3858435c29e45c00c090), [`c4ee7ad`](https://github.com/emdash-cms/emdash/commit/c4ee7ad838c5fcbc7939fe8102cd87d5d6856e68)]:
  - @emdash-cms/auth@0.11.0
  - emdash@0.11.0

## 0.2.2

### Patch Changes

- Updated dependencies [[`a2d3658`](https://github.com/emdash-cms/emdash/commit/a2d3658e510f292bf1fbe6b0a9e8e4f02ebc1e03), [`c8a3a2c`](https://github.com/emdash-cms/emdash/commit/c8a3a2cce6bfdcdc6521556bcc507f88bd79ba31), [`699e1b3`](https://github.com/emdash-cms/emdash/commit/699e1b3d208a5ef4bca5dc3a40a39291e484f060), [`71f4e7d`](https://github.com/emdash-cms/emdash/commit/71f4e7d85b2568dbadd9dc6ff26160789cb24e47), [`7e32092`](https://github.com/emdash-cms/emdash/commit/7e32092596149ae2886bae34c8d2f4bad86dbe2f), [`2e2b8e9`](https://github.com/emdash-cms/emdash/commit/2e2b8e90c099f3422808f0e1da9c83a9ec533b64), [`9146931`](https://github.com/emdash-cms/emdash/commit/91469312df211304d51576c9aef621148707b6d3)]:
  - emdash@0.10.0
  - @emdash-cms/auth@0.10.0

## 0.2.1

### Patch Changes

- Updated dependencies [[`e2b3c6c`](https://github.com/emdash-cms/emdash/commit/e2b3c6cd930d5fa6fc607a0b26fd796f5b0f98b2), [`9dfc65c`](https://github.com/emdash-cms/emdash/commit/9dfc65c42c04c41088e0c8f5a8ca4347643e2fea), [`e0dc6fb`](https://github.com/emdash-cms/emdash/commit/e0dc6fb8adadc0e048f3f314d62bfa98d9bb48d4), [`c22fb3a`](https://github.com/emdash-cms/emdash/commit/c22fb3a10d445f12cca91620c9258d50695afa44), [`6a4e9b8`](https://github.com/emdash-cms/emdash/commit/6a4e9b8b0fa6064989224a42b14de435f487a76f), [`0ee372a`](https://github.com/emdash-cms/emdash/commit/0ee372a7f33eecce7d90e12624923d2d9c132adf), [`22a16ee`](https://github.com/emdash-cms/emdash/commit/22a16eed607a4e81391ecb6c45fe2e59aaca92fe), [`1e2b024`](https://github.com/emdash-cms/emdash/commit/1e2b02486ee0407e4f50b8342ba1a9e7d060e405), [`81662e9`](https://github.com/emdash-cms/emdash/commit/81662e98fcf1ad0ee880d4f1af96271c527d7423), [`2f22f57`](https://github.com/emdash-cms/emdash/commit/2f22f57abadf305cf6d3ce07ee78290178e032d1), [`ef3f076`](https://github.com/emdash-cms/emdash/commit/ef3f076c8112e9dffc2a87c019e5521e823f5e86), [`a9c29ea`](https://github.com/emdash-cms/emdash/commit/a9c29ea584300f6cf67206bedcb1d39f05ea1c26), [`e7df21f`](https://github.com/emdash-cms/emdash/commit/e7df21f0adca795cdb233d6e64cd543ead7e2347), [`d5f7c48`](https://github.com/emdash-cms/emdash/commit/d5f7c481a507868f470361cfd715a5828640d45a), [`8ae227c`](https://github.com/emdash-cms/emdash/commit/8ae227cceade5c9852897c7b56f89e7422ee82a1), [`e2d5d16`](https://github.com/emdash-cms/emdash/commit/e2d5d160acea4444945b1ea79c80ca9ce138965b), [`0d98c62`](https://github.com/emdash-cms/emdash/commit/0d98c620a5f407648f3b7f3cbd30b642c74be607), [`64bf5b9`](https://github.com/emdash-cms/emdash/commit/64bf5b98125ca18ec26f7e0e65a71fcbe71fd44f), [`e81aa0f`](https://github.com/emdash-cms/emdash/commit/e81aa0f717be11bacdff30ed9bbc454824268555), [`0041d76`](https://github.com/emdash-cms/emdash/commit/0041d7699b32b77b4cd2ecd77b97340f0dd3abce), [`cee403d`](https://github.com/emdash-cms/emdash/commit/cee403d5c008feb9ca60bb7201e151b828737743), [`a8bac5d`](https://github.com/emdash-cms/emdash/commit/a8bac5d7216e185b1bd9a2aaaeaa9a0306ab066e), [`5b6f059`](https://github.com/emdash-cms/emdash/commit/5b6f059d06175ae0cb740d1ba32867d1ec6b2249), [`a86ff80`](https://github.com/emdash-cms/emdash/commit/a86ff80836fed175508ff06f744c7ad6b805627c), [`d4be24f`](https://github.com/emdash-cms/emdash/commit/d4be24f478a0c8d0a7bba3c299e11105bba3ed94), [`eb6dbd0`](https://github.com/emdash-cms/emdash/commit/eb6dbd056717fd076a8b5fa807d91516a00f5f2f)]:
  - emdash@0.9.0
  - @emdash-cms/auth@0.9.0

## 0.2.0

### Minor Changes

- [#398](https://github.com/emdash-cms/emdash/pull/398) [`31333dc`](https://github.com/emdash-cms/emdash/commit/31333dc593e2b9128113e4e923455209f11853fd) Thanks [@simnaut](https://github.com/simnaut)! - Adds pluggable auth provider system with AT Protocol as the first plugin-based provider. Refactors GitHub and Google OAuth from hardcoded buttons into the same `AuthProviderDescriptor` interface. All auth methods (passkey, AT Protocol, GitHub, Google) are equal options on the login page and setup wizard.

### Patch Changes

- Updated dependencies [[`493e317`](https://github.com/emdash-cms/emdash/commit/493e3172d4539d8e041e6d2bf2d7d2dc89b2a10d), [`3eca9d5`](https://github.com/emdash-cms/emdash/commit/3eca9d54be03a803d35e112f4114f85f53a23acd), [`3eca9d5`](https://github.com/emdash-cms/emdash/commit/3eca9d54be03a803d35e112f4114f85f53a23acd), [`37ada52`](https://github.com/emdash-cms/emdash/commit/37ada52a62e94f4f0581f4356ba55dc978863f49), [`0557b62`](https://github.com/emdash-cms/emdash/commit/0557b62ec646e49eeb5e28686d50b4e8746338be), [`5a581d9`](https://github.com/emdash-cms/emdash/commit/5a581d966cc1da72637a76ad42a7ac3b81ec59c3), [`0ecd3b4`](https://github.com/emdash-cms/emdash/commit/0ecd3b4901eb721825b36eb4812506032e43da14), [`3138432`](https://github.com/emdash-cms/emdash/commit/31384322537070db8c35e4f93f4ffe8225d784d6), [`70924cd`](https://github.com/emdash-cms/emdash/commit/70924cd19b4227b3a1ecfad6618f1a80530a378b), [`1f0f6f2`](https://github.com/emdash-cms/emdash/commit/1f0f6f2507d026f2b5c60c254432bfc327b3474f), [`3eca9d5`](https://github.com/emdash-cms/emdash/commit/3eca9d54be03a803d35e112f4114f85f53a23acd), [`e402890`](https://github.com/emdash-cms/emdash/commit/e402890fcd8647fdfe847bb34aa9f9e7094473dd), [`3eca9d5`](https://github.com/emdash-cms/emdash/commit/3eca9d54be03a803d35e112f4114f85f53a23acd), [`f5658f0`](https://github.com/emdash-cms/emdash/commit/f5658f052f7294039f7ea8c5eb8b49af263beb0d), [`3eca9d5`](https://github.com/emdash-cms/emdash/commit/3eca9d54be03a803d35e112f4114f85f53a23acd), [`3eca9d5`](https://github.com/emdash-cms/emdash/commit/3eca9d54be03a803d35e112f4114f85f53a23acd), [`b6cb2e6`](https://github.com/emdash-cms/emdash/commit/b6cb2e6c7001d37a0558e22953eba41013457528), [`3eca9d5`](https://github.com/emdash-cms/emdash/commit/3eca9d54be03a803d35e112f4114f85f53a23acd), [`cf1edae`](https://github.com/emdash-cms/emdash/commit/cf1edae6ac3e5cd8c72fd43a09bb80bae5cc8031), [`b352e88`](https://github.com/emdash-cms/emdash/commit/b352e881fedb7f6fdc35f9d75402f67caba7f154), [`31333dc`](https://github.com/emdash-cms/emdash/commit/31333dc593e2b9128113e4e923455209f11853fd), [`da3d065`](https://github.com/emdash-cms/emdash/commit/da3d0656a4431365176cca65dc2bedf5eca19ce3), [`3eca9d5`](https://github.com/emdash-cms/emdash/commit/3eca9d54be03a803d35e112f4114f85f53a23acd), [`3eca9d5`](https://github.com/emdash-cms/emdash/commit/3eca9d54be03a803d35e112f4114f85f53a23acd), [`3eca9d5`](https://github.com/emdash-cms/emdash/commit/3eca9d54be03a803d35e112f4114f85f53a23acd), [`47978b5`](https://github.com/emdash-cms/emdash/commit/47978b5e1b69b671d2ea5c08ee0bbf4c72d1594d), [`3eca9d5`](https://github.com/emdash-cms/emdash/commit/3eca9d54be03a803d35e112f4114f85f53a23acd)]:
  - emdash@1.0.0
  - @emdash-cms/auth@1.0.0
