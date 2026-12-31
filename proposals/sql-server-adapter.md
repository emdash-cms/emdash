---
title: Add a Microsoft SQL Server database adapter
type: feature-plan
status: proposed
authors:
  - Syahrul Bhudi Ferdiansyah (@SyahrulBhudiF)
discussion: null
initiative: null
created: 2026-12-15
---

# Add a Microsoft SQL Server database adapter

## Problem and user case

EmDash currently ships database adapters for SQLite, libSQL, and PostgreSQL. Sites that run on Microsoft SQL Server cannot use EmDash without adding a new adapter, even when the rest of the stack fits EmDash well.

I ran into this while building a site with EmDash and Astro for my office. The office requires SQL Server, so I had to choose between abandoning EmDash or adding SQL Server support. I would rather use EmDash and Astro than switch to WordPress or Moodle, or build another CMS from scratch. Other teams with the same database requirement need the same provider.

## Proposed behavior

Add a first-class `mssql()` database adapter backed by Kysely's built-in `MssqlDialect`, with `tedious` as the database driver and `tarn` for connection pooling.

A site enables it in `astro.config.mjs`:

```js
import { defineConfig } from "astro/config";
import emdash from "emdash/astro";
import { mssql } from "emdash/db";

export default defineConfig({
	integrations: [
		emdash({
			database: mssql({}),
		}),
	],
});
```

Connection settings may be passed to `mssql()` or read from environment variables at runtime:

| Variable                           | Default        | Purpose                                                               |
| ---------------------------------- | -------------- | --------------------------------------------------------------------- |
| `MSSQL_HOST`                       | `127.0.0.1`    | SQL Server host                                                       |
| `MSSQL_PORT`                       | `1433`         | SQL Server port                                                       |
| `MSSQL_DATABASE`                   | `emdash`       | Database name                                                         |
| `MSSQL_USER`                       | `sa`           | Login user                                                            |
| `MSSQL_PASSWORD`                   | falls back to `MSSQL_SA_PASSWORD` | Login password                                    |
| `MSSQL_ENCRYPT`                    | `true`         | Encrypt the connection                                                |
| `MSSQL_TRUST_SERVER_CERTIFICATE`   | `false`        | Trust a self-signed certificate for local development                 |
| `MSSQL_POOL_MIN` / `MSSQL_POOL_MAX`| `0` / `10`     | Connection pool bounds                                                |

The adapter provides:

- SQL Server migrations for the existing EmDash schema, indexes, seed rows, and migration history. Fresh databases use a generated baseline schema; later runs are no-ops.
- Dynamic collection schema generation, including SQL Server column types and index handling for custom collections and fields.
- Cross-dialect query support for pagination (`TOP` / `OFFSET ... FETCH`), upserts (`MERGE`), `RETURNING` via `OUTPUT`, transactions, JSON helpers, and repository queries.
- Content search compatible with SQL Server using `CHARINDEX` matching, scoring, title scope, snippets, and suggestions, without requiring SQL Server Full-Text Search to be installed.
- Existing SQLite, libSQL, and PostgreSQL adapters keep their current behavior.

## Goals

- Add SQL Server as a supported database adapter with environment-based configuration.
- Keep the adapter additive and preserve existing database adapters and their public behavior.
- Support migrations, dynamic collections, content writes, options upserts, transactions, pagination, and search on SQL Server.
- Provide a direct migration executor for deployment and CLI migration flows.
- Verify the adapter against a real SQL Server 2022 instance in Docker.

## Non-goals

- Replacing SQLite, libSQL, or PostgreSQL as defaults.
- Native SQL Server Full-Text Search integration in the first version. Application-level `CHARINDEX` search covers the existing collection search contract without requiring the Full-Text Search feature to be installed.
- SQL Server trigger-based media usage capture. Capture triggers are a no-op on SQL Server in this proposal, and media usage repair returns complete.
- Azure AD, Managed Identity, or Entra ID authentication. This proposal uses SQL Server username/password authentication.
- Full transfer import/export validation on SQL Server. Transfer types recognize `mssql`, but end-to-end transfer behavior is not validated here.
- Admin UI changes. The proposal adds a database adapter, not a new admin screen.

## Interfaces and compatibility

- `emdash/db` exports `mssql()` and `MssqlConfig`. `DatabaseDialectType` gains `"mssql"`.
- New entrypoints: `emdash/db/mssql` for runtime and `emdash/internal/db/mssql-migrations` for migrations.
- `tarn` and `tedious` are optional dependencies, matching how the other dialect drivers are exposed.
- The configuration descriptor produced by `mssql()` is serializable and includes the environment variable names used by the migration manifest.
- Existing adapters and their stored schemas are unchanged. A SQL Server site starts from the SQL Server baseline schema, and existing SQLite, libSQL, and PostgreSQL data is untouched.
- SQL Server search returns the same result shape as existing search, but uses `CHARINDEX` rather than an FTS index, so ranking and matching may differ at the edges.
- This is a feature plan rather than an RFC because the change is additive, follows the existing database adapter architecture, and does not change existing adapters or break existing data. If maintainers prefer an RFC for a new database provider, this proposal can be converted.

## Errors and edge cases

- Missing password fails with a clear error naming `MSSQL_PASSWORD` and `MSSQL_SA_PASSWORD`.
- Invalid port, pool bounds, or boolean values fail during configuration resolution with the setting name and accepted range.
- Upserts without explicit insert values, without a target table, or without conflict columns fail with descriptive errors.
- `OFFSET` without `ORDER BY` fails with a clear SQL Server pagination error.
- Migrations acquire a SQL Server application lock, create `_emdash_migrations` and `_emdash_migrations_lock` when missing, and reject a partial migration state instead of guessing.
- The baseline adapts foreign-key actions to SQL Server cascade rules and omits the SQLite-specific filtered index `idx__emdash_transfer_operations_active_import`.
- SQL Server text keys use bounded `nvarchar` lengths for indexed columns and `nvarchar(max)` for unindexed text and JSON payloads.
- A connection without `MSSQL_TRUST_SERVER_CERTIFICATE=true` uses certificate validation by default; local development against the Docker container sets it explicitly.

## Verification

- Integration tests against SQL Server 2022 in Docker cover connection setup, Unicode values, transaction rollback, pagination, fresh migrations, repeated migration no-ops, dynamic collections, content create/update/publish, options upserts, and search.
- Unit tests cover dialect helpers, column codecs, and transfer transformations touched by the adapter.
- Workspace checks on the implementation branch: `pnpm typecheck`, `pnpm lint`, and `pnpm format:check`.
- A local EmDash site is initialized, edited, published, and rendered through the SQL Server adapter.
- A runnable starter repository and Docker Compose file live at [`SyahrulBhudiF/emdash-sqlserv`](https://github.com/SyahrulBhudiF/emdash-sqlserv).
- The prototype implementation is on the [`feat/mssql-adapter` branch of SyahrulBhudiF/emdash](https://github.com/SyahrulBhudiF/emdash/tree/feat/mssql-adapter).

## Open questions

- Should SQL Server search eventually use native Full-Text Search with a `CHARINDEX` fallback, or is application-level search acceptable for the first version?
- Should SQL Server media usage capture be implemented with triggers, or is the no-op plus repair behavior acceptable?
- Should Azure AD, Managed Identity, and older SQL Server versions be supported in a follow-up?
- Should transfer import/export be fully supported and validated on SQL Server before this is considered complete?
