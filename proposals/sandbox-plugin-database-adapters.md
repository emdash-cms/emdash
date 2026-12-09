---
title: Database adapter support for Cloudflare sandbox plugins
type: rfc
status: proposed
authors:
  - Kevin Kyburz (@swissky)
champion: Kevin Kyburz (@swissky)
sponsor: Kevin Kyburz (@swissky)
discussions:
  - https://github.com/emdash-cms/emdash/discussions/4405
created: 2026-10-25
---

# Database adapter support for Cloudflare sandbox plugins

## Summary

Make sandboxed plugins running through the Cloudflare Worker Loader use the database configured for the site. `PluginBridge` and `bridge-media.ts` currently construct Kysely instances with `D1Dialect` and call `env.DB.prepare()` directly. On sites configured with Hyperdrive or Durable Objects SQL, bridge operations fail or hit a separate database when a D1 binding also exists.

This RFC proposes passing the site's serializable `DatabaseDescriptor` through `SandboxOptions` into `PluginBridgeProps` and resolving the build-selected `virtual:emdash/dialect` module inside the bridge for each database-backed RPC. All bridge database operations (including media deletion) move to core repositories or dialect-neutral Kysely queries, and runtime callbacks passed into the sandbox runner resolve the active request-scoped database rather than closing over the isolate singleton. Each bridge RPC acquires its own database scope and releases adapter-owned resources in `finally`.

## Problem and user case

The Cloudflare sandbox bridge runs as a separate Worker Entrypoint (`PluginBridge`), paired with an invocation-scoped `PluginRuntimeBridge` for host callbacks. Both paths currently assume D1:

- `packages/cloudflare/src/sandbox/bridge.ts` creates `new D1Dialect({ database: this.env.DB })` and runs raw `this.env.DB.prepare()` statements across content, media, storage, KV, users, taxonomies, and site-write fences.
- `packages/cloudflare/src/sandbox/bridge-media.ts` queries and deletes from `media` via `env.DB.prepare()`, called from both `PluginBridge.mediaDelete()` and `PluginRuntimeBridge.mediaDelete()`.
- `EmDashRuntime` initializes `SandboxOptions.beforeContentWrite` and `SandboxOptions.taxonomyWrite` over the cold-start singleton `db`, rather than resolving the active request-scoped database through `resolveDb()`. On Hyperdrive, that singleton holds a socket opened on the first request and fails on later requests.

This limitation is tracked in [issue #1623](https://github.com/emdash-cms/emdash/issues/1623). A site operator using Hyperdrive or Durable Objects SQL cannot run sandboxed plugins without either failing or maintaining a separate D1 binding whose data diverges from the rest of the site.

## Example

A site configures Hyperdrive and the Cloudflare sandbox runner:

```ts
import { defineConfig } from "astro/config";
import emdash from "emdash/astro";
import { hyperdrive, sandbox } from "@emdash-cms/cloudflare";

export default defineConfig({
	integrations: [
		emdash({
			database: hyperdrive({ binding: "HYPERDRIVE" }),
			sandboxRunner: sandbox(),
		}),
	],
});
```

When a sandboxed plugin calls `ctx.storage.get("settings", "theme")`, `PluginBridge` opens a database scope through `virtual:emdash/dialect` using the trusted descriptor from `ctx.props`, runs the query against Hyperdrive's primary uncached binding, and closes the event-scoped pool before the RPC returns. The plugin never sees or selects a database binding.

## Goals

- Support sandboxed plugin database operations on all Cloudflare production adapters: D1, Hyperdrive/PostgreSQL, and Durable Objects SQL.
- Route every Cloudflare bridge database call (including `mediaDelete`) and every sandbox runtime callback to the site's configured database, even when a separate `DB` binding is present in `env`.
- Keep bundling selective: resolve only the build-selected `virtual:emdash/dialect` adapter so D1 and Durable Objects SQL sites do not pull in `pg`.
- Release adapter-owned resources after each bridge RPC, including on error paths, without retaining request-bound I/O across events.
- Preserve capability checks, plugin scoping, validation, locale behavior, storage indexes, site-write fences, and media-byte access through the configured storage binding.
- Cover all database-backed bridge surfaces: content and revisions; media metadata, upload confirmation, and deletion; users; taxonomies and bylines; settings, plugin storage, and KV; comments; redirects; cron; site-write fences; export epochs; and legacy KV cleanup.
- Keep the Node/workerd sandbox runner compatible with its existing injected `options.db`.
- Remove the D1-only limitation from the Hyperdrive and sandbox deployment documentation once all supported adapters pass their tests.

## Non-goals

- Let plugins choose database adapters, bindings, credentials, or connection strings.
- Change plugin-facing database APIs or capability names (capability consolidation is handled separately in [PR #5363](https://github.com/emdash-cms/emdash/pull/5363)).
- Add database adapters beyond those supported by `@emdash-cms/cloudflare`.
- Change sandbox execution or database lifecycle in non-Cloudflare runtimes.

## Detailed design

### Configuration flow

The runtime configuration holds a serializable `DatabaseDescriptor` (`entrypoint` and `config`), while `SandboxOptions` currently carries only the in-process Kysely instance `db`. Extend `SandboxOptions` with an optional `database?: DatabaseDescriptor`, populated from `deps.config.database` in `EmDashRuntime`.

`CloudflareSandboxRunner` forwards `options.database` into `PluginBridgeProps` when constructing the loopback `PluginBridge` binding. Keep this strictly separate from host callbacks (`beforeContentWrite`, `taxonomyWrite`, `contentActions`, `contentCreate`, `commentModerate`).

Never pass a Kysely instance, adapter callback, pool, or raw credential through Worker Loader props. Derive `database` solely from trusted EmDash configuration. The Node/workerd runner continues using its injected `options.db`.

### Bridge database lifecycle

Add a bridge-owned helper (`withBridgeDb`) that resolves the build-selected `virtual:emdash/dialect` module lazily and creates a scoped Kysely instance for each database-backed bridge RPC:

- **Single-adapter bundling:** Importing `virtual:emdash/dialect` mirrors `packages/core/src/astro/middleware.ts` and `packages/core/src/loader.ts`. The bundler includes only the site's configured adapter, so D1 and DO SQL Workers do not bundle `pg` or unused adapter code. Consumers that load the bridge outside Astro (such as `@emdash-cms/plugin-test`) provide a virtual module stub for `virtual:emdash/dialect`.
- **Per-RPC scope:** The lifetime boundary is one bridge RPC, not a plugin invocation. Worker Loader calls can execute as separate events, so the bridge never caches a Kysely instance, pool, D1 session, or Durable Object stub on `PluginBridge` or at module scope.
- **Primary / uncached routing:** `withBridgeDb` calls `adapter.createRequestScopedDb({ config: descriptor.config, isAuthenticated: true, isWrite: true, cookies: noopCookies, url: syntheticBridgeUrl })`. Setting `isAuthenticated: true` and `isWrite: true` selects:
  - the primary uncached binding on Hyperdrive (never `cachedBinding`),
  - `first-primary` on D1 when sessions are enabled (falling back to `createDialect` when sessions are disabled or unavailable), and
  - primary routing (`forcePrimary: true`) on Durable Objects SQL, avoiding browser-cookie dependencies or bounded replica-wait timeouts for plugin read-after-write consistency.
- **Cleanup in `finally`:** When `createRequestScopedDb` returns a scope with `close()`, `withBridgeDb` invokes `scope.close()` in `finally` (and awaits `db.destroy()` when `close()` is absent). A cleanup error must not mask the original operation error.
- **Fail-closed on configured descriptor:** If `descriptor` is present and the virtual adapter cannot construct a database scope or dialect (missing binding, malformed config, unsupported adapter), throw a host-side configuration error. Never silently fall back to `env.DB`.
- **Legacy descriptor-less construction:** When `PluginBridge` is constructed without `ctx.props.database` (for existing direct-construction tests or callers), keep a compatibility fallback to `this.env.DB` only if `this.env.DB` is present, and destroy the temporary Kysely instance in `finally`. If neither `descriptor` nor `this.env.DB` is available, fail with a clear configuration error.

### Database operations, media deletion, and runtime callbacks

Move all adapter-independent database operations in `packages/cloudflare/src/sandbox/bridge.ts` and `packages/cloudflare/src/sandbox/bridge-media.ts` onto core repositories, core plugin access helpers, or dialect-neutral Kysely queries:

- **Remove raw D1 calls:** Replace every `this.env.DB.prepare()`, `this.env.DB.batch()`, and direct `new D1Dialect(...)` call across site-write fences, export epochs, KV read/write/list/delete and legacy KV cleanup, storage batch writes (`putMany`), content create/delete fallbacks, taxonomy and user queries, and media upload confirmation. Validate dynamic identifiers (collection names, field names) and parameterize all values.
- **Media deletion (`bridge-media.ts`):** Change `deleteMedia` to accept a scoped Kysely `db` (or run inside `withBridgeDb`) plus the storage binding, replacing `env.DB.prepare("SELECT ...")` and `env.DB.prepare("DELETE ...")` with Kysely queries. Both `PluginBridge.mediaDelete()` and `PluginRuntimeBridge.mediaDelete()` use this adapter-neutral implementation so media deletion works on Hyperdrive and Durable Objects SQL as well as D1.
- **Runtime callbacks (`EmDashRuntime` and `PluginRuntimeBridge`):** `PluginRuntimeBridge` already restores the originating request's `AsyncLocalStorage` context via `AsyncLocalStorage.snapshot()`. However, `EmDashRuntime` currently passes `beforeContentWrite: () => assertSiteWriteAllowed(db)` and `taxonomyWrite: createTaxonomyAccessWithWrite(db)` closed over the cold-start singleton `db`. Update these callbacks to resolve the active database at call time via `resolveDb()` (matching the in-process pipeline at `beforeContentWrite: () => assertSiteWriteAllowed(resolveDb())`), so callback-backed mutations on Hyperdrive and Durable Objects SQL never touch a stale singleton socket.
- **Preserve behavioral invariants:** Keep capability checks, storage collection allowlists and index maintenance, content locale selection, media-usage activation and site-write fences, cursor pagination, missing-table handling, and media-byte access through the configured storage binding unchanged.

### Error behavior

A missing binding, invalid descriptor, connection failure, query failure, or cleanup failure produces a host-side error and preserves the existing bridge RPC error serialization and plugin-facing error shapes. Cleanup runs after operation failures without replacing the original error. No failed operation retries against a different database binding.

## Compatibility and migration

This is an additive runtime change for Cloudflare Worker Loader bridge calls. Existing D1 sites continue using their configured D1 database, and plugin-facing APIs remain unchanged. Sites using Hyperdrive or Durable Objects SQL gain sandboxed plugin support without adding a `DB` binding.

- `emdash` gains the optional `database?: DatabaseDescriptor` field on `SandboxOptions`.
- `@emdash-cms/cloudflare` updates `PluginBridge`, `PluginRuntimeBridge`, `bridge-media.ts`, and `CloudflareSandboxRunner` to resolve `virtual:emdash/dialect`.
- `@emdash-cms/plugin-test` stubs `virtual:emdash/dialect` in its test harness Vite plugin so external plugin test suites work without an Astro build.
- The Node/workerd runner remains on its injected `options.db`.
- No database schema migration is required. All affected published packages need patch changesets.

## Security and privacy

The Worker Loader isolate receives only the bridge RPC surface, never the `DatabaseDescriptor`, credentials, bindings, Kysely instance, or connection pool. `PluginBridge` and `PluginRuntimeBridge` continue enforcing capabilities and scoping plugin storage by plugin ID. Dynamic SQL identifiers remain validated before query construction, and values are parameterized through Kysely.

Tests must verify that a coexisting `DB` binding is never touched when Hyperdrive or Durable Objects SQL is configured, and that no connection or stub leaks across events.

## Performance

This change adds no queries to logged-out page renders; it affects only bridge RPCs made by sandboxed plugins.

Opening and closing a Hyperdrive `pg.Pool` per bridge RPC adds connection setup work when a plugin makes N sequential database RPCs in one invocation. Reusing a TCP socket across Worker events is invalid on Workers, so per-RPC scoping is required for correctness. On D1 and Durable Objects SQL, `createRequestScopedDb` creates lightweight session/stub wrappers without opening TCP sockets. The implementation PR measures representative bridge RPC latency on Hyperdrive and verifies that cold-start Worker module count stays bounded because only the configured adapter is bundled.

## Failure handling

If adapter resolution or connection creation fails, fail the bridge RPC against the configured adapter and return the existing RPC error shape. Do not fall back to a coexisting `DB` binding when a descriptor is configured. Always close acquired resources in `finally` on both success and error paths. Logs may name the operation and adapter category, never secrets, connection strings, or user content.

## Verification

- **No-D1 Hyperdrive test:** Verify a bridge configured with Hyperdrive and no `DB` binding runs storage, content, KV, taxonomy, user, settings, and media deletion operations against PostgreSQL.
- **Coexisting-D1 isolation test:** Verify that when both Hyperdrive (or DO SQL) and a `DB` binding exist in `env`, every bridge RPC (including `mediaDelete`) uses the configured adapter and never queries `env.DB`.
- **Same-database parity:** Verify reads and writes performed by sandboxed plugins and non-sandboxed runtime code observe the same database across D1, Hyperdrive/PostgreSQL, and Durable Objects SQL.
- **Lifecycle and cleanup:** Verify connections/scopes are acquired per RPC, closed on both success and failure, never reused across events, and cleanup errors do not mask operation errors.
- **Durable Objects SQL primary routing:** Verify DO SQL bridge calls set `forcePrimary: true` and satisfy read-after-write consistency across consecutive RPCs.
- **Runtime callbacks:** Verify `beforeContentWrite`, `taxonomyWrite`, `contentCreate`, `contentActions`, `commentModerate`, and `mediaDelete` run against the active request-scoped database (never a stale cold-start singleton) even when concurrent requests hit different databases.
- **Harness and consumer builds:** Verify `@emdash-cms/plugin-test` resolves `virtual:emdash/dialect` in external consumer projects, and verify D1 Worker builds do not bundle `pg`.
- **Full validation:** Run root `pnpm format`, `pnpm build`, `pnpm lint:quick`, `pnpm typecheck`, package tests, and real PostgreSQL (`EMDASH_TEST_PG`) and workerd suites.

## Rollout and implementation

An initial bot prototype exists in [PR #4725](https://github.com/emdash-cms/emdash/pull/4725) (targeting [issue #1623](https://github.com/emdash-cms/emdash/issues/1623)), which already implements `virtual:emdash/dialect` resolution in `withBridgeDb` and removes raw D1 queries in `bridge.ts`. Completing the design from this RFC requires finishing the two remaining gaps identified against current `main` (updating `bridge-media.ts` / `mediaDelete` off `env.DB.prepare()` and switching `EmDashRuntime`'s `beforeContentWrite` / `taxonomyWrite` closures to `resolveDb()`), plus rebasing on current `main` (and coordinating with [PR #5363](https://github.com/emdash-cms/emdash/pull/5363) if it lands first).

Implementation sequence:

1. Add `database?: DatabaseDescriptor` to `SandboxOptions` and thread it from `EmDashRuntime` through `CloudflareSandboxRunner` into `PluginBridgeProps`.
2. Add `withBridgeDb` using `virtual:emdash/dialect`, stub `virtual:emdash/dialect` in `@emdash-cms/plugin-test`, and migrate all bridge queries in `bridge.ts` and `bridge-media.ts` off D1-only APIs.
3. Update `EmDashRuntime`'s sandbox runner callbacks (`beforeContentWrite`, `taxonomyWrite`) to use `resolveDb()` instead of closing over the cold-start singleton `db`.
4. Add adapter-backed tests for D1, Hyperdrive/PostgreSQL, and Durable Objects SQL, including `mediaDelete` and runtime callback scoping.
5. Remove the D1-only notes from adapter JSDoc and deployment docs (`database.mdx`, `plugin-sandbox.mdx`).
6. Add changesets for `emdash`, `@emdash-cms/cloudflare`, and `@emdash-cms/plugin-test`, and update this proposal's status and implementation PR link when shipping.

## Alternatives

- **Keep the bridge D1-only and document the limitation:** Leaves sandboxed plugins unusable on Hyperdrive and Durable Objects SQL deployments.
- **Static switch importing all adapters inside `PluginBridge`:** Bundles `pg` and every Cloudflare adapter into D1 Workers, inflating cold-start module count and requiring optional peer dependencies that D1 sites do not install. Using `virtual:emdash/dialect` avoids this completely.
- **Pass an open Kysely instance or callback through Worker Loader props:** Crosses a serialization and isolation boundary and retains request-bound I/O across Worker events.
- **Maintain per-dialect raw SQL branches in `PluginBridge`:** Duplicates core repository logic and increases SQLite/PostgreSQL divergence risk.

## Drawbacks

- Hyperdrive opens and closes a `pg.Pool` per database-backed bridge RPC, adding per-RPC overhead for plugins that perform many sequential bridge calls.
- Durable Objects SQL bridge reads route to the primary rather than replicas, trading replica locality for predictable read-after-write behavior without browser bookmark cookies.
- Non-Astro consumers of `@emdash-cms/cloudflare/sandbox` (such as `@emdash-cms/plugin-test`) must provide a `virtual:emdash/dialect` Vite stub.
- Full adapter verification relies on `EMDASH_TEST_PG` and workerd test environments.

## Open questions

- **Missing-descriptor policy:** This RFC recommends keeping the `this.env.DB` fallback only when `ctx.props.database` is omitted (so existing direct-construction callers do not break), while failing closed whenever `ctx.props.database` is present. Maintainers should confirm whether that compatibility fallback should stay or whether missing descriptors should fail closed immediately.
- **Governance path for #1623 / #4725:** Should this land via this RFC first (since it defines the cross-package `virtual:emdash/dialect` contract for `PluginBridge`, `SandboxOptions`, and `@emdash-cms/plugin-test`), or should the remaining gaps be folded directly into [PR #4725](https://github.com/emdash-cms/emdash/pull/4725) as a bug fix for [issue #1623](https://github.com/emdash-cms/emdash/issues/1623)?
