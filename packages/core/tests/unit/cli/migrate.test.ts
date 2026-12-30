import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { runCommand } from "citty";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { MigrationSignal } from "../../../src/cli/commands/migrate.js";
import {
	loadProjectMigrationExecutor,
	loadProjectMigrationIdentity,
	MIGRATE_EXIT_CODES,
	migrateCommand,
	readMigrationManifestFile,
	runMigrateCommand,
	type MigrateCommandDependencies,
} from "../../../src/cli/commands/migrate.js";
import { MigrationLockHeldError } from "../../../src/database/migrations/runner.js";
import { createCoreMigrationIdentity } from "../../../src/migrations/identity.js";
import type { MigrationManifestV1 } from "../../../src/migrations/manifest.js";
import type { MigrationExecutor, MigrationReport } from "../../../src/migrations/protocol.js";

async function fixture(
	options: {
		pending?: string[];
		unknownApplied?: string[];
		executed?: string[];
		interactive?: boolean;
	} = {},
) {
	const identity = await createCoreMigrationIdentity("1.2.3", ["001_initial"]);
	const manifest: MigrationManifestV1 = {
		schemaVersion: 1,
		emdashVersion: identity.emdashVersion,
		migrationSet: { names: [...identity.names], fingerprint: identity.fingerprint },
		i18n: null,
		database: {
			type: "sqlite",
			executorEntrypoint: "project-executor",
			executorConfig: { url: "file:./data.db" },
		},
	};
	const target = Object.freeze({
		kind: "sqlite",
		label: "/project/data.db",
		fingerprint: "a".repeat(64),
	});
	const calls: string[] = [];
	const execute = vi.fn(async (): Promise<MigrationReport> => {
		calls.push("execute");
		return {
			target,
			knownApplied: [],
			pending: options.pending ?? [],
			unknownApplied: options.unknownApplied ?? [],
			executed: options.executed ?? [],
		};
	});
	const dispose = vi.fn(async () => undefined);
	const executor: MigrationExecutor = { target, execute, dispose };
	const createExecutor = vi.fn(async () => {
		calls.push("target");
		return executor;
	});
	const stdout: string[] = [];
	const stderr: string[] = [];
	const signalHandlers = new Map<MigrationSignal, () => Promise<void>>();
	const dependencies: MigrateCommandDependencies = {
		cwd: "/project/subdirectory",
		env: {},
		interactive: options.interactive ?? false,
		findProjectRoot: vi.fn(async () => {
			calls.push("root");
			return "/project";
		}),
		readManifest: vi.fn(async () => {
			calls.push("manifest");
			return manifest;
		}),
		buildManifestFromConfig: vi.fn(async () => manifest),
		loadProjectIdentity: vi.fn(async () => {
			calls.push("identity");
			return identity;
		}),
		loadProjectExecutor: vi.fn(async () => {
			calls.push("executor-module");
			return createExecutor;
		}),
		confirm: vi.fn(async () => true),
		writeStdout: (value) => {
			calls.push("stdout");
			stdout.push(value);
		},
		writeStderr: (value) => {
			calls.push("stderr");
			stderr.push(value);
		},
		onSignal: (signal, handler) => {
			signalHandlers.set(signal, handler);
			return () => signalHandlers.delete(signal);
		},
		cleanupTimeoutMs: 10,
	};
	return {
		calls,
		createExecutor,
		dependencies,
		dispose,
		execute,
		manifest,
		signalHandlers,
		stderr,
		stdout,
		target,
	};
}

describe("runMigrateCommand", () => {
	it("validates project identity before loading the executor and prints the target before SQL", async () => {
		const context = await fixture({ pending: ["001_initial"] });

		const exitCode = await runMigrateCommand(
			{ check: true, database: "override.db" },
			context.dependencies,
		);

		expect(exitCode).toBe(MIGRATE_EXIT_CODES.pending);
		expect(context.calls.slice(0, 5)).toEqual([
			"root",
			"manifest",
			"identity",
			"executor-module",
			"target",
		]);
		expect(context.calls.indexOf("stderr")).toBeLessThan(context.calls.indexOf("execute"));
		expect(context.execute).toHaveBeenCalledOnce();
		expect(context.execute).toHaveBeenCalledWith({
			action: "check",
			i18n: null,
			artifact: {
				emdashVersion: "1.2.3",
				migrationSetFingerprint: context.manifest.migrationSet.fingerprint,
			},
		});
		expect(context.dependencies.loadProjectExecutor).toHaveBeenCalledWith(
			"/project",
			"project-executor",
		);
		expect(context.dispose).toHaveBeenCalledOnce();
	});

	it("requires the expected target fingerprint for noninteractive apply", async () => {
		const missing = await fixture();
		const mismatch = await fixture();

		await expect(runMigrateCommand({}, missing.dependencies)).resolves.toBe(
			MIGRATE_EXIT_CODES.confirmation,
		);
		await expect(
			runMigrateCommand({ expectedTargetFingerprint: "b".repeat(64) }, mismatch.dependencies),
		).resolves.toBe(MIGRATE_EXIT_CODES.confirmation);
		expect(missing.execute).not.toHaveBeenCalled();
		expect(mismatch.execute).not.toHaveBeenCalled();
		expect(missing.stderr.join("\n")).toContain("--expected-target-fingerprint");
		expect(mismatch.stderr.join("\n")).not.toContain("b".repeat(64));
	});

	it("passes every target override to the project-local executor", async () => {
		const context = await fixture({ pending: ["001_initial"] });
		const overrides = {
			database: "custom.db",
			databaseUrlEnv: "CUSTOM_DATABASE_URL",
			d1: "database-id",
			accountId: "account-id",
			wranglerConfig: "wrangler.custom.jsonc",
			wranglerEnv: "staging",
		};

		await runMigrateCommand({ check: true, ...overrides }, context.dependencies);

		expect(context.createExecutor).toHaveBeenCalledWith(context.manifest.database.executorConfig, {
			projectRoot: "/project",
			env: {},
			overrides,
		});
	});

	it("rejects a stale project identity before resolving an executor or target", async () => {
		const context = await fixture();
		context.dependencies.loadProjectIdentity = vi.fn(async () =>
			createCoreMigrationIdentity("9.9.9", ["001_initial"]),
		);

		const exitCode = await runMigrateCommand({ status: true }, context.dependencies);

		expect(exitCode).toBe(MIGRATE_EXIT_CODES.error);
		expect(context.dependencies.loadProjectExecutor).not.toHaveBeenCalled();
		expect(context.createExecutor).not.toHaveBeenCalled();
	});

	it("prompts before interactive apply and reports executed migration names", async () => {
		const context = await fixture({ interactive: true, executed: ["001_initial"] });

		const exitCode = await runMigrateCommand({}, context.dependencies);

		expect(exitCode).toBe(MIGRATE_EXIT_CODES.success);
		expect(context.dependencies.confirm).toHaveBeenCalledOnce();
		expect(context.execute).toHaveBeenCalledOnce();
		expect(context.stdout.join("\n")).toContain("001_initial");
	});

	it("uses stable check and status exit-code behavior", async () => {
		const pending = await fixture({ pending: ["001_initial"] });
		const unknown = await fixture({
			pending: ["001_initial"],
			unknownApplied: ["999_foreign"],
		});
		const status = await fixture({
			pending: ["001_initial"],
			unknownApplied: ["999_foreign"],
		});

		await expect(runMigrateCommand({ check: true }, pending.dependencies)).resolves.toBe(
			MIGRATE_EXIT_CODES.pending,
		);
		await expect(runMigrateCommand({ check: true }, unknown.dependencies)).resolves.toBe(
			MIGRATE_EXIT_CODES.unknownApplied,
		);
		await expect(runMigrateCommand({ status: true }, status.dependencies)).resolves.toBe(
			MIGRATE_EXIT_CODES.success,
		);
		expect(status.stdout.join("\n")).toContain("Known applied");
		expect(status.stdout.join("\n")).toContain("Pending");
		expect(status.stdout.join("\n")).toContain("Unknown applied");
	});

	it("emits one stable JSON report while writing the preflight target to stderr", async () => {
		const context = await fixture({ pending: ["001_initial"] });

		const exitCode = await runMigrateCommand({ status: true, json: true }, context.dependencies);

		expect(exitCode).toBe(MIGRATE_EXIT_CODES.success);
		expect(context.stdout).toHaveLength(1);
		expect(JSON.parse(context.stdout[0]!)).toEqual({
			target: context.target,
			knownApplied: [],
			pending: ["001_initial"],
			unknownApplied: [],
			executed: [],
		});
		expect(context.stderr.join("\n")).toContain(context.target.fingerprint);
	});

	it("rejects array-shaped executor reports", async () => {
		const context = await fixture();
		const report = Object.assign([], {
			target: context.target,
			knownApplied: [],
			pending: [],
			unknownApplied: [],
			executed: [],
		});
		context.execute.mockResolvedValueOnce(report);

		const exitCode = await runMigrateCommand({ status: true, json: true }, context.dependencies);

		expect(exitCode).toBe(MIGRATE_EXIT_CODES.error);
		expect(context.stdout).toEqual([]);
		expect(context.stderr.join("\n")).toContain("invalid report");
		expect(context.dispose).toHaveBeenCalledOnce();
	});

	it("rejects reports for a different migration target", async () => {
		const context = await fixture();
		context.execute.mockResolvedValueOnce({
			target: { ...context.target, fingerprint: "b".repeat(64) },
			knownApplied: [],
			pending: [],
			unknownApplied: [],
			executed: [],
		});

		const exitCode = await runMigrateCommand({ status: true, json: true }, context.dependencies);

		expect(exitCode).toBe(MIGRATE_EXIT_CODES.error);
		expect(context.stdout).toEqual([]);
		expect(context.stderr.join("\n")).toContain("report target does not match");
		expect(context.dispose).toHaveBeenCalledOnce();
	});

	it("reports a held migration lock in human and JSON status output", async () => {
		const lock = { id: "1788264000000", heldSince: "2026-09-01T12:00:00.000Z" };
		const human = await fixture({ pending: ["001_initial"] });
		const json = await fixture({ pending: ["001_initial"] });
		for (const context of [human, json]) {
			context.execute.mockResolvedValueOnce({
				target: context.target,
				knownApplied: [],
				pending: ["001_initial"],
				unknownApplied: [],
				executed: [],
				lock,
			});
		}

		await runMigrateCommand({ status: true }, human.dependencies);
		await runMigrateCommand({ status: true, json: true }, json.dependencies);

		expect(human.stdout[0]).toBe(
			"Migration lock: held since 2026-09-01T12:00:00.000Z (id 1788264000000)",
		);
		expect(JSON.parse(json.stdout[0]!)).toMatchObject({ lock });
	});

	it("rejects an executor lock report that is not a lock id and timestamp", async () => {
		const context = await fixture();
		context.execute.mockResolvedValueOnce({
			target: context.target,
			knownApplied: [],
			pending: [],
			unknownApplied: [],
			executed: [],
			lock: { id: "1; DROP TABLE", heldSince: "yesterday" },
		});

		const exitCode = await runMigrateCommand({ status: true }, context.dependencies);

		expect(exitCode).toBe(MIGRATE_EXIT_CODES.error);
		expect(context.stdout).toEqual([]);
		expect(context.stderr.join("\n")).toContain("invalid lock report");
	});

	it("prints a held-lock error with its docs link and lock id intact", async () => {
		const context = await fixture();
		context.dependencies.env = {
			PORT: "4000",
			DATABASE_URL: "postgres://user:very-secret@example.com/db",
		};
		context.execute.mockRejectedValueOnce(new MigrationLockHeldError(1788264000000));

		const exitCode = await runMigrateCommand(
			{ expectedTargetFingerprint: context.target.fingerprint },
			context.dependencies,
		);

		expect(exitCode).toBe(MIGRATE_EXIT_CODES.error);
		expect(context.stderr.at(-1)).toBe(
			"The migration lock has been held since 2026-09-01T12:00:00.000Z (lock 1788264000000). " +
				"A migration may still be running; if none is, check the database and release the lock: " +
				"https://docs.emdashcms.com/deployment/core-migrations/#release-a-stuck-migration-lock",
		);
	});

	it("confirms a lock release and sends only the confirmed lock id", async () => {
		const context = await fixture({ interactive: true, pending: ["001_initial"] });

		const exitCode = await runMigrateCommand(
			{ releaseLock: "1788264000000" },
			context.dependencies,
		);

		expect(exitCode).toBe(MIGRATE_EXIT_CODES.success);
		expect(context.dependencies.confirm).toHaveBeenCalledWith(
			expect.stringContaining(`Release migration lock 1788264000000 on ${context.target.label}?`),
		);
		expect(context.execute).toHaveBeenCalledWith(
			expect.objectContaining({ action: "release-lock", lockId: "1788264000000" }),
		);
		expect(context.stdout[0]).toBe("Released migration lock 1788264000000.");
	});

	it("requires confirmation or the target fingerprint before releasing a lock", async () => {
		const declined = await fixture({ interactive: true });
		declined.dependencies.confirm = vi.fn(async () => false);
		const noninteractive = await fixture();

		await expect(
			runMigrateCommand({ releaseLock: "1788264000000" }, declined.dependencies),
		).resolves.toBe(MIGRATE_EXIT_CODES.confirmation);
		await expect(
			runMigrateCommand({ releaseLock: "1788264000000" }, noninteractive.dependencies),
		).resolves.toBe(MIGRATE_EXIT_CODES.confirmation);

		expect(declined.execute).not.toHaveBeenCalled();
		expect(noninteractive.execute).not.toHaveBeenCalled();
		expect(noninteractive.stderr.join("\n")).toContain(
			"Noninteractive lock release requires --expected-target-fingerprint",
		);
	});

	it("confirms a lock take-over and applies under the confirmed lock id", async () => {
		const context = await fixture({
			interactive: true,
			pending: [],
			executed: ["001_initial"],
		});

		const exitCode = await runMigrateCommand(
			{ takeOverLock: "1788264000000" },
			context.dependencies,
		);

		expect(exitCode).toBe(MIGRATE_EXIT_CODES.success);
		expect(context.dependencies.confirm).toHaveBeenCalledWith(
			expect.stringContaining(
				`Take over migration lock 1788264000000 on ${context.target.label} and apply EmDash migrations?`,
			),
		);
		expect(context.execute).toHaveBeenCalledWith(
			expect.objectContaining({ action: "take-over-lock", lockId: "1788264000000" }),
		);
		expect(context.stdout).toEqual(
			expect.arrayContaining(["Took over migration lock 1788264000000.", "Executed: 001_initial"]),
		);
	});

	it("requires confirmation or the target fingerprint before taking over a lock", async () => {
		const declined = await fixture({ interactive: true });
		declined.dependencies.confirm = vi.fn(async () => false);
		const noninteractive = await fixture();

		await expect(
			runMigrateCommand({ takeOverLock: "1788264000000" }, declined.dependencies),
		).resolves.toBe(MIGRATE_EXIT_CODES.confirmation);
		await expect(
			runMigrateCommand({ takeOverLock: "1788264000000" }, noninteractive.dependencies),
		).resolves.toBe(MIGRATE_EXIT_CODES.confirmation);

		expect(declined.execute).not.toHaveBeenCalled();
		expect(declined.stderr).toContain("Lock take-over cancelled.");
		expect(noninteractive.execute).not.toHaveBeenCalled();
		expect(noninteractive.stderr.join("\n")).toContain(
			"Noninteractive lock take-over requires --expected-target-fingerprint",
		);
	});

	it.each([
		[{ releaseLock: "" }],
		[{ releaseLock: "abc" }],
		[{ releaseLock: "1788264000000", status: true }],
		[{ releaseLock: "1788264000000", check: true }],
		[{ takeOverLock: "" }],
		[{ takeOverLock: "abc" }],
		[{ takeOverLock: "1788264000000", status: true }],
		[{ takeOverLock: "1788264000000", check: true }],
		[{ takeOverLock: "1788264000000", releaseLock: "1788264000000" }],
	])("rejects %o before reading a manifest", async (options) => {
		const context = await fixture();

		const exitCode = await runMigrateCommand(options, context.dependencies);

		expect(exitCode).toBe(MIGRATE_EXIT_CODES.error);
		expect(context.dependencies.readManifest).not.toHaveBeenCalled();
	});

	it("disposes once on failure without leaking executor errors or environment secrets", async () => {
		const context = await fixture();
		context.dependencies.env = { DATABASE_URL: "postgres://user:very-secret@example.com/db" };
		context.execute.mockRejectedValueOnce(
			new Error("failed postgres://user:very-secret@example.com/db token=very-secret"),
		);

		const exitCode = await runMigrateCommand(
			{ expectedTargetFingerprint: context.target.fingerprint },
			context.dependencies,
		);

		expect(exitCode).toBe(MIGRATE_EXIT_CODES.error);
		expect(context.execute).toHaveBeenCalledOnce();
		expect(context.dispose).toHaveBeenCalledOnce();
		expect(context.stderr.join("\n")).not.toContain("very-secret");
		expect(context.stderr.join("\n")).not.toContain("postgres://");
	});

	it("preserves useful executor errors after redaction", async () => {
		const context = await fixture();
		context.execute.mockRejectedValueOnce(
			new Error("Cannot apply migrations with unknown applied migrations: 999_foreign"),
		);

		await runMigrateCommand(
			{ expectedTargetFingerprint: context.target.fingerprint },
			context.dependencies,
		);

		expect(context.stderr.join("\n")).toContain(
			"Cannot apply migrations with unknown applied migrations: 999_foreign",
		);
	});

	it("fails on cleanup errors when there is no primary failure", async () => {
		const context = await fixture({ pending: ["001_initial"] });
		context.dispose.mockRejectedValueOnce(new Error("cleanup secret"));

		const exitCode = await runMigrateCommand({ status: true }, context.dependencies);

		expect(exitCode).toBe(MIGRATE_EXIT_CODES.error);
		expect(context.stderr.join("\n")).toContain("Migration executor cleanup failed");
		expect(context.stderr.join("\n")).not.toContain("cleanup secret");
	});

	it("bounds signal cleanup and does not let cleanup replace the primary error", async () => {
		const context = await fixture();
		let rejectExecute: ((error: Error) => void) | undefined;
		context.execute.mockImplementationOnce(
			() =>
				new Promise((_, reject) => {
					rejectExecute = reject;
				}),
		);
		context.dispose.mockRejectedValueOnce(new Error("cleanup secret"));

		const run = runMigrateCommand(
			{ expectedTargetFingerprint: context.target.fingerprint },
			context.dependencies,
		);
		await vi.waitFor(() => expect(context.execute).toHaveBeenCalledOnce());
		await context.signalHandlers.get("SIGTERM")?.();
		rejectExecute?.(new Error("primary secret"));

		await expect(run).resolves.toBe(MIGRATE_EXIT_CODES.interrupted);
		expect(context.dispose).toHaveBeenCalledOnce();
		expect(context.stderr.join("\n")).not.toContain("primary secret");
		expect(context.stderr.join("\n")).not.toContain("cleanup secret");
	});

	it("rejects conflicting discovery options before reading a manifest", async () => {
		const context = await fixture();

		const exitCode = await runMigrateCommand(
			{ manifest: "custom.json", fromConfig: true, config: "astro.config.mjs" },
			context.dependencies,
		);

		expect(exitCode).toBe(MIGRATE_EXIT_CODES.error);
		expect(context.dependencies.readManifest).not.toHaveBeenCalled();
		expect(context.dependencies.buildManifestFromConfig).not.toHaveBeenCalled();
	});

	it("rejects check and status together before reading a manifest", async () => {
		const context = await fixture();

		const exitCode = await runMigrateCommand({ check: true, status: true }, context.dependencies);

		expect(exitCode).toBe(MIGRATE_EXIT_CODES.error);
		expect(context.dependencies.readManifest).not.toHaveBeenCalled();
	});

	it("explains how to create or bypass a missing default manifest", async () => {
		await expect(
			readMigrationManifestFile("/missing/.emdash/migrations.json", true),
		).rejects.toThrow("Build the project or use --from-config");
	});

	it("does not report other manifest read failures as a missing build", async () => {
		const directory = await mkdtemp(join(tmpdir(), "emdash-manifest-read-error-"));
		try {
			await expect(readMigrationManifestFile(directory, true)).rejects.toThrow(
				"Could not read migration manifest",
			);
		} finally {
			await rm(directory, { force: true, recursive: true });
		}
	});

	it("announces explicit trusted config evaluation", async () => {
		const context = await fixture({ pending: ["001_initial"] });

		await runMigrateCommand(
			{ fromConfig: true, config: "astro.config.mjs", status: true },
			context.dependencies,
		);

		expect(context.dependencies.buildManifestFromConfig).toHaveBeenCalledWith(
			"/project",
			"astro.config.mjs",
		);
		expect(context.stderr.join("\n")).toContain("Using trusted evaluated Astro configuration");
	});
});

describe("project-local migration module resolution", () => {
	const tempDirectories: string[] = [];

	afterEach(async () => {
		await Promise.all(
			tempDirectories.splice(0).map((path) => rm(path, { force: true, recursive: true })),
		);
	});

	async function writeModule(path: string, contents: string): Promise<void> {
		await mkdir(dirname(path), { recursive: true });
		await writeFile(path, contents);
	}

	it("resolves identity and executor from pnpm-linked project dependencies", async () => {
		const root = await mkdtemp(join(tmpdir(), "emdash-cli-project-resolution-"));
		tempDirectories.push(root);
		const modules = join(root, "node_modules");
		const emdashPackage = join(modules, ".pnpm", "emdash@project", "node_modules", "emdash");
		const identity = await createCoreMigrationIdentity("7.6.5-project", ["001_project"]);
		await writeFile(join(root, "package.json"), '{"type":"module"}');
		await writeModule(
			join(emdashPackage, "package.json"),
			JSON.stringify({
				name: "emdash",
				type: "module",
				exports: {
					"./migrations": "./migrations.js",
					"./project-executor": "./executor.js",
				},
			}),
		);
		await writeModule(
			join(emdashPackage, "migrations.js"),
			`export async function getCoreMigrationIdentity() { return ${JSON.stringify(identity)}; }`,
		);
		await writeModule(
			join(emdashPackage, "executor.js"),
			`export async function createMigrationExecutor(config, context) {
				return {
					target: { kind: "test", label: context.projectRoot + "/" + config.name, fingerprint: "${"c".repeat(64)}" },
					async execute() { throw new Error("not called"); }
				};
			}`,
		);
		await mkdir(modules, { recursive: true });
		await symlink(emdashPackage, join(modules, "emdash"), "dir");

		await expect(loadProjectMigrationIdentity(root)).resolves.toEqual(identity);
		const factory = await loadProjectMigrationExecutor(root, "emdash/project-executor");
		const executor = await factory(
			{ name: "project.db" },
			{ projectRoot: root, env: {}, overrides: {} },
		);
		expect(executor.target).toEqual({
			kind: "test",
			label: `${root}/project.db`,
			fingerprint: "c".repeat(64),
		});
	});

	it("parses --cloudflare-config and --cloudflare-mode CLI flags into executor overrides", async () => {
		const root = await mkdtemp(join(tmpdir(), "emdash-cli-cf-flags-"));
		tempDirectories.push(root);
		const identity = await createCoreMigrationIdentity("1.2.3", ["001_initial"]);
		const modules = join(root, "node_modules");
		const emdashPackage = join(modules, "emdash");
		await writeFile(join(root, "package.json"), '{"type":"module"}');
		await writeModule(
			join(emdashPackage, "package.json"),
			JSON.stringify({
				name: "emdash",
				type: "module",
				exports: {
					"./migrations": "./migrations.js",
					"./project-executor": "./executor.js",
				},
			}),
		);
		await writeModule(join(emdashPackage, "identity.json"), JSON.stringify(identity));
		await writeModule(
			join(emdashPackage, "migrations.js"),
			`import { readFile } from "node:fs/promises";
export async function getCoreMigrationIdentity() {
	return JSON.parse(await readFile(new URL("./identity.json", import.meta.url), "utf8"));
}`,
		);
		await writeModule(
			join(emdashPackage, "executor.js"),
			`export async function createMigrationExecutor(_config, context) {
				const target = {
					kind: "d1",
					label: String(context.overrides?.cloudflareConfig ?? "missing"),
					environment: String(context.overrides?.cloudflareMode ?? "missing"),
					fingerprint: "${"d".repeat(64)}",
				};
				return {
					target,
					async execute() {
						return { target, knownApplied: ["001_initial"], pending: [], unknownApplied: [], executed: [] };
					},
				};
			}`,
		);
		const manifestPath = join(root, ".emdash", "migrations.json");
		await writeModule(
			manifestPath,
			JSON.stringify({
				schemaVersion: 1,
				emdashVersion: identity.emdashVersion,
				migrationSet: { names: [...identity.names], fingerprint: identity.fingerprint },
				i18n: null,
				database: {
					type: "sqlite",
					executorEntrypoint: "emdash/project-executor",
					executorConfig: { binding: "DB" },
				},
			}),
		);

		const previousCwd = process.cwd();
		const previousExitCode = process.exitCode;
		let stdout = "";
		const writeSpy = vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
			stdout += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
			return true;
		});
		const stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
		try {
			process.chdir(root);
			await runCommand(migrateCommand, {
				rawArgs: [
					"--status",
					"--json",
					"--cloudflare-config",
					"cloudflare.config.ts",
					"--cloudflare-mode",
					"staging",
				],
			});
			expect(process.exitCode).toBe(MIGRATE_EXIT_CODES.success);
		} finally {
			writeSpy.mockRestore();
			stderrSpy.mockRestore();
			process.chdir(previousCwd);
			process.exitCode = previousExitCode;
		}
		const report = JSON.parse(stdout);
		expect(report.target).toMatchObject({
			kind: "d1",
			label: "cloudflare.config.ts",
			environment: "staging",
		});
	});
});
