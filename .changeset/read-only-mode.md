---
"emdash": minor
---

Adds read-only mode, which lets an administrator stop every write to a site except sign-in, access removal, exports, and backups, while the public site and the admin stay readable. Use it while moving a site, restoring a backup, investigating an incident, or keeping a retired site online as an archive.

Turn the mode on and off, and see which entries are open in the editor, with the new `emdash site read-only` commands:

```sh
npx emdash site read-only on --message "The site is moving to a new account."
npx emdash site read-only status
npx emdash site read-only off
```

The same operations are available as `GET`, `PUT`, and `DELETE /_emdash/api/admin/read-only`. They require an administrator, and API tokens also need the `admin` scope. The admin has no switch for the mode.

While the mode is on, every other write fails with `503 SITE_READ_ONLY`, whether it comes from the admin, the REST API, MCP, a plugin, or the scheduler. Site code that writes EmDash's tables through `getDb()` gets a database error. Writes already under way when the mode turns on are refused too. On PostgreSQL, turning the mode on waits up to 30 seconds for earlier write transactions to end. Scheduled publishing and plugin cron pause until the mode is off. Migrations still run, so you can upgrade a read-only site. A raw database backup taken while the mode is on restores with it on, and site packages never carry it. The admin manifest reports the mode as `readOnly`. See the [read-only mode guide](https://docs.emdashcms.com/guides/read-only-mode/).

Sites that sign in with AT Protocol should update `@emdash-cms/auth-atproto` at the same time, so that sign-in can't create or link accounts while the mode is on.

#### Changes for every site

Upgrading runs a migration that adds guard triggers to every content table and to the tables that hold the content model, media records, taxonomies, bylines, revisions, SEO records, menus, widgets, sections, redirects, comments, editorial comments, site options, and plugin storage. These changes apply whether or not you turn the mode on:

- Each write to one of these tables runs a trigger that looks up the read-only state in `options` by primary key. The trigger runs once per written row on SQLite, libSQL, and D1. On PostgreSQL, it runs once per statement, and once per row for `options` and plugin storage.
- Recording a redirect hit no longer changes the redirect's `updated_at`, so redirect traffic no longer restarts a running site export.
- On SQLite, libSQL, and D1, a migration run that applies pending migrations writes and then deletes an `emdash:read_only_bypass` row in `options`.

#### Downgrading

The triggers stay in the database after a downgrade. An older EmDash version running against a database with read-only mode on gets a database error for every write to these tables and can't turn the mode off. Turn read-only mode off before you downgrade. If the site already runs an older version, turn the mode off with this statement:

```sql
DELETE FROM options WHERE name = 'emdash:read_only';
```

While the mode is off, the triggers don't change how an older version behaves.
