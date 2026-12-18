import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { sql, type Kysely } from "kysely";
import type { Migration } from "kysely/migration";
import { Pool } from "pg";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createDatabase } from "../../../src/database/connection.js";
import { createMigrator, runMigrations } from "../../../src/database/migrations/runner.js";
import { isReadOnlyGuardError } from "../../../src/database/read-only-guard.js";
import { OptionsRepository } from "../../../src/database/repositories/options.js";
import type { Database } from "../../../src/database/types.js";
import { READ_ONLY_BYPASS_OPTION, READ_ONLY_OPTION } from "../../../src/read-only.js";
import { SchemaRegistry } from "../../../src/schema/registry.js";
import {
	createTestDatabase,
	describeEachDialect,
	hasPgTestDatabase,
	PG_CONNECTION_STRING,
	setupForDialectWithCollections,
	teardownForDialect,
	type DialectTestContext,
} from "../../utils/test-db.js";

const GUARD_MIGRATION = "103_read_only_guard";

async function freeze(db: Kysely<Database>): Promise<void> {
	await sql`INSERT INTO options (name, value) VALUES (${READ_ONLY_OPTION}, '{}')`.execute(db);
}

async function bypassRow(db: Kysely<Database>): Promise<string | null> {
	const row = await db
		.selectFrom("options")
		.select("value")
		.where("name", "=", READ_ONLY_BYPASS_OPTION)
		.executeTakeFirst();
	return row?.value ?? null;
}

async function registeredMigrations(
	db: Kysely<Database>,
	migrationTableSchema?: string,
): Promise<Record<string, Migration>> {
	const migrations = await createMigrator(db, { migrationTableSchema }).getMigrations();
	return Object.fromEntries(migrations.map((info) => [info.name, info.migration]));
}

function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

async function refusal(write: Promise<unknown>): Promise<unknown> {
	return write.then(
		() => null,
		(error: unknown) => error,
	);
}

describeEachDialect("migrations while read-only", (dialect) => {
	let ctx: DialectTestContext;

	beforeEach(async () => {
		ctx = await setupForDialectWithCollections(dialect);
		await sql`INSERT INTO ec_post (id, slug, title) VALUES ('post-1', 'one', 'One')`.execute(
			ctx.db,
		);
	});

	afterEach(async () => {
		await teardownForDialect(ctx);
	});

	async function migrate(
		extra: Record<string, Migration>,
		readOnlyBypass?: { ttlSeconds: number; refreshMs: number },
	) {
		const migrationTableSchema = ctx.pgCtx?.schemaName;
		return runMigrations(ctx.db, {
			migrationTableSchema,
			migrations: { ...(await registeredMigrations(ctx.db, migrationTableSchema)), ...extra },
			readOnlyBypass,
		});
	}

	it("applies a migration that writes guarded tables while the mode is on", async () => {
		await freeze(ctx.db);
		let outsideWrite: unknown = "not attempted";

		const { applied } = await migrate({
			"999_update_posts": {
				async up(db) {
					await sql`UPDATE ec_post SET title = 'Migrated'`.execute(db);
					await sql`INSERT INTO options (name, value) VALUES ('site:migrated', 'true')`.execute(db);
					if (dialect === "postgres") {
						outsideWrite = await refusal(
							sql`UPDATE _emdash_collections SET label = 'Outside'`.execute(ctx.db),
						);
					}
				},
			},
		});

		expect(applied).toEqual(["999_update_posts"]);
		const posts = await sql<{ title: string }>`SELECT title FROM ec_post`.execute(ctx.db);
		expect(posts.rows).toEqual([{ title: "Migrated" }]);
		if (dialect === "postgres") expect(isReadOnlyGuardError(outsideWrite)).toBe(true);
		expect(await bypassRow(ctx.db)).toBeNull();
		expect(
			isReadOnlyGuardError(await refusal(sql`UPDATE ec_post SET title = 'After'`.execute(ctx.db))),
		).toBe(true);
	});

	it("completes a run that is already going when the mode turns on", async () => {
		const { applied } = await migrate({
			"998_freeze_midway": {
				async up(db) {
					await sql`UPDATE ec_post SET title = 'Before freeze'`.execute(db);
					await sql`INSERT INTO options (name, value) VALUES (${READ_ONLY_OPTION}, '{}')`.execute(
						db,
					);
					await sql`UPDATE ec_post SET title = 'After freeze'`.execute(db);
				},
			},
			"999_next": {
				async up(db) {
					await sql`UPDATE ec_post SET slug = 'migrated'`.execute(db);
				},
			},
		});

		expect(applied).toEqual(["998_freeze_midway", "999_next"]);
		const posts = await sql<{
			title: string;
			slug: string;
		}>`SELECT title, slug FROM ec_post`.execute(ctx.db);
		expect(posts.rows).toEqual([{ title: "After freeze", slug: "migrated" }]);
		expect(isReadOnlyGuardError(await refusal(sql`DELETE FROM ec_post`.execute(ctx.db)))).toBe(
			true,
		);
	});

	if (dialect === "sqlite") {
		describe("SQLite bypass row", () => {
			function slowMigration(): Migration {
				return {
					async up(db) {
						for (let step = 0; step < 5; step++) {
							await sleep(250);
							await sql`UPDATE ec_post SET title = ${`Step ${step}`}`.execute(db);
						}
					},
				};
			}

			it("refreshes the expiry so a run longer than it completes", async () => {
				await freeze(ctx.db);

				const { applied } = await migrate(
					{ "999_slow": slowMigration() },
					{ ttlSeconds: 0.5, refreshMs: 100 },
				);

				expect(applied).toEqual(["999_slow"]);
				expect(await bypassRow(ctx.db)).toBeNull();
			});

			it("stops a run that outlives an expiry it never refreshes", async () => {
				await freeze(ctx.db);

				const error = await refusal(
					migrate({ "999_slow": slowMigration() }, { ttlSeconds: 0.5, refreshMs: 60_000 }),
				);

				expect(isReadOnlyGuardError(error)).toBe(true);
				expect(await bypassRow(ctx.db)).toBeNull();
			});

			it("removes the row when a migration fails", async () => {
				const error = await refusal(
					migrate({
						"999_fails": {
							async up(db) {
								await sql`UPDATE ec_post SET title = 'Partial'`.execute(db);
								throw new Error("migration failed");
							},
						},
					}),
				);

				expect(error).toBeInstanceOf(Error);
				expect(await bypassRow(ctx.db)).toBeNull();
			});

			it("leaves the row of a runner that wrote it after this run did", async () => {
				const otherRun = JSON.stringify({ until: "2999-01-01T00:00:00.000Z", run: "other" });

				const { applied } = await migrate({
					"999_overlapping_run": {
						async up(db) {
							await sql`
								UPDATE options SET value = ${otherRun} WHERE name = ${READ_ONLY_BYPASS_OPTION}
							`.execute(db);
						},
					},
				});

				expect(applied).toEqual(["999_overlapping_run"]);
				expect(await bypassRow(ctx.db)).toBe(otherRun);
			});

			it("writes the row only for migrations after the guard migration", async () => {
				const statements: unknown[][] = [];
				const fresh = createTestDatabase();
				const executor = fresh.getExecutor();
				const logged = fresh.withPlugin({
					transformQuery(args) {
						statements.push([...executor.compileQuery(args.node, args.queryId).parameters]);
						return args.node;
					},
					transformResult: async (args) => args.result,
				});
				try {
					const registered = await registeredMigrations(ctx.db);
					const throughGuard = Object.fromEntries(
						Object.entries(registered).filter(([name]) => name <= GUARD_MIGRATION),
					);

					await runMigrations(logged, { migrations: throughGuard });

					expect(statements.some((params) => params.includes(READ_ONLY_BYPASS_OPTION))).toBe(false);
				} finally {
					await fresh.destroy();
				}
			});

			it("only bypasses while the expiry is in the future and the value is valid", async () => {
				const options = new OptionsRepository(ctx.db);
				const setBypass = (value: string) =>
					sql`
						INSERT INTO options (name, value) VALUES (${READ_ONLY_BYPASS_OPTION}, ${value})
						ON CONFLICT (name) DO UPDATE SET value = excluded.value
					`.execute(ctx.db);

				await setBypass("not json");
				await options.set("site:title", "Open");

				await freeze(ctx.db);
				expect(isReadOnlyGuardError(await refusal(options.set("site:title", "x")))).toBe(true);

				await setBypass(JSON.stringify({ until: "2000-01-01T00:00:00.000Z" }));
				expect(isReadOnlyGuardError(await refusal(options.set("site:title", "x")))).toBe(true);

				await setBypass(JSON.stringify({ until: "2999-01-01T00:00:00.000Z" }));
				await options.set("site:title", "Bypassed");
				expect(await options.get("site:title")).toBe("Bypassed");
			});
		});
	}
});

describe.skipIf(!hasPgTestDatabase)("dump of a frozen PostgreSQL database", () => {
	let ctx: DialectTestContext;

	beforeEach(async () => {
		ctx = await setupForDialectWithCollections("postgres");
	});

	afterEach(async () => {
		await teardownForDialect(ctx);
	});

	it.skipIf(!hasCommand("pg_dump") || !hasCommand("psql"))(
		"restores with pg_dump and psql frozen",
		async (test) => {
			const server = await sql<{ version: string }>`SHOW server_version_num`.execute(ctx.db);
			const serverMajor = Math.floor(Number(server.rows[0]?.version) / 10_000);
			const dumpMajor = Number(
				/(\d+)/.exec(execFileSync("pg_dump", ["--version"], { encoding: "utf8" }))?.[1],
			);
			if (dumpMajor < serverMajor) test.skip();

			const schema = ctx.pgCtx!.schemaName;
			await sql`INSERT INTO ec_post (id, slug, title) VALUES ('post-1', 'one', 'One')`.execute(
				ctx.db,
			);
			await freeze(ctx.db);
			const database = await sql<{ name: string }>`SELECT current_database() AS name`.execute(
				ctx.db,
			);
			const dump = execFileSync(
				"pg_dump",
				[
					"--no-owner",
					"--no-privileges",
					`--schema=${schema}`,
					withDatabase(database.rows[0]!.name),
				],
				{ encoding: "utf8" },
			);

			const target = `emdash_test_restore_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
			const admin = new Pool({ connectionString: PG_CONNECTION_STRING, max: 1 });
			await admin.query(`CREATE DATABASE ${target}`);
			const restored = new Pool({
				connectionString: withDatabase(target),
				max: 1,
				options: `-c search_path=${schema},public`,
			});
			try {
				execFileSync("psql", ["-v", "ON_ERROR_STOP=1", "-q", withDatabase(target)], {
					input: dump,
					stdio: ["pipe", "ignore", "pipe"],
				});

				const posts = await restored.query("SELECT title FROM ec_post");
				expect(posts.rows).toEqual([{ title: "One" }]);
				const error = await restored
					.query("UPDATE ec_post SET title = 'x'")
					.catch((caught) => caught);
				expect(isReadOnlyGuardError(error)).toBe(true);
				const optionError = await restored
					.query("INSERT INTO options (name, value) VALUES ('site:title', '\"x\"')")
					.catch((caught) => caught);
				expect(isReadOnlyGuardError(optionError)).toBe(true);
			} finally {
				await restored.end();
				await admin.query(`DROP DATABASE IF EXISTS ${target} WITH (FORCE)`);
				await admin.end();
			}
		},
		30_000,
	);
});

function withDatabase(database: string): string {
	const url = new URL(PG_CONNECTION_STRING);
	url.pathname = `/${database}`;
	return url.toString();
}

describe("migrations while read-only on a SQLite file", () => {
	let dir: string;

	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "emdash-read-only-"));
	});

	afterEach(() => {
		rmSync(dir, { recursive: true, force: true });
	});

	it("applies the guard triggers again once a stalled run's bypass expires", async () => {
		const path = join(dir, "data.db");
		const runner = createDatabase({ url: `file:${path}` });
		const other = createDatabase({ url: `file:${path}` });
		let release = () => {};
		let started = () => {};
		const stalled = new Promise<void>((resolve) => {
			release = resolve;
		});
		const running = new Promise<void>((resolve) => {
			started = resolve;
		});
		try {
			await runMigrations(runner);
			await freeze(runner);
			const run = runMigrations(runner, {
				migrations: {
					...(await registeredMigrations(runner)),
					"999_stalls": {
						async up() {
							started();
							await stalled;
						},
					},
				},
				readOnlyBypass: { ttlSeconds: 0.5, refreshMs: 60_000 },
			});
			await running;

			const options = new OptionsRepository(other);
			await options.set("site:title", "During the run");
			await sleep(700);
			expect(isReadOnlyGuardError(await refusal(options.set("site:title", "Expired")))).toBe(true);

			release();
			await run;
			expect(await bypassRow(other)).toBeNull();
		} finally {
			release();
			await runner.destroy();
			await other.destroy();
		}
	});

	it.skipIf(!hasCommand("sqlite3"))(
		"restores a dump of a frozen database frozen",
		async () => {
			const source = join(dir, "source.db");
			const restored = join(dir, "restored.db");
			const db = createDatabase({ url: `file:${source}` });
			try {
				await runMigrations(db);
				await new SchemaRegistry(db).createCollection({ slug: "notes", label: "Notes" });
				await sql`INSERT INTO ec_notes (id, slug) VALUES ('note-1', 'one')`.execute(db);
				await freeze(db);
			} finally {
				await db.destroy();
			}

			const dump = execFileSync("sqlite3", [source, ".dump"], { encoding: "utf8" });
			execFileSync("sqlite3", [restored], { input: dump });

			const copy = createDatabase({ url: `file:${restored}` });
			try {
				const notes = await sql<{ id: string }>`SELECT id FROM ec_notes`.execute(copy);
				expect(notes.rows).toEqual([{ id: "note-1" }]);
				expect(isReadOnlyGuardError(await refusal(sql`DELETE FROM ec_notes`.execute(copy)))).toBe(
					true,
				);
				expect(
					isReadOnlyGuardError(await refusal(new OptionsRepository(copy).set("site:title", "x"))),
				).toBe(true);
			} finally {
				await copy.destroy();
			}
		},
		30_000,
	);
});

function hasCommand(command: string): boolean {
	try {
		execFileSync(command, ["--version"], { stdio: "ignore" });
		return true;
	} catch {
		return false;
	}
}
