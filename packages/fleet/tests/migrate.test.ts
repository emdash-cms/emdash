import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { resolveFleetConfig } from "../src/config.js";
import { cliMigrator, type MigrationRun } from "../src/migrate.js";
import { FleetProviderError, siteSpec } from "../src/provider.js";
import { createRedactor } from "../src/redact.js";

describe("the emdash migrate runner", () => {
	let projectDir: string;

	beforeEach(async () => {
		projectDir = await mkdtemp(join(tmpdir(), "emdash-fleet-migrate-"));
		await writeFile(join(projectDir, "package.json"), JSON.stringify({ name: "site" }));
	});

	afterEach(async () => {
		await rm(projectDir, { recursive: true, force: true });
	});

	function migration(dir: string): MigrationRun {
		const fleet = resolveFleetConfig(
			{
				name: "agency",
				defaults: { layout: "shared", project: dir },
				sites: { bakery: { url: "https://bakery.example.com" } },
			},
			join(dir, "fleet.config.ts"),
		);
		return {
			site: siteSpec(fleet, fleet.sites[0]!),
			projectDir: dir,
			target: [],
			env: {},
			redact: createRedactor(),
		};
	}

	it("says the project has no emdash when it isn't installed, even if another copy can be found", async () => {
		await expect(cliMigrator.status(migration(projectDir))).rejects.toThrow(
			`${projectDir} has no \`emdash\` installed`,
		);
	});

	async function installEmdash(cli: string) {
		const emdash = join(projectDir, "node_modules", "emdash");
		await mkdir(emdash, { recursive: true });
		await writeFile(
			join(emdash, "package.json"),
			JSON.stringify({ name: "emdash", type: "module", exports: { "./cli": "./cli.mjs" } }),
		);
		await writeFile(join(emdash, "cli.mjs"), cli);
	}

	it.each([
		"D1 API request failed: HTTP 429",
		"Rate limit exceeded",
		"The API answered Too Many Requests",
		"A request to the Cloudflare API failed. [code: 971]",
		"Please wait and consider throttling your request speed",
		"Cloudflare API rate limit reached. Retry after 30 seconds.",
		'{"type":"rate_limit_error","status":429,"errors":[]}',
	])("reports a failure for the platform's rate limit as RATE_LIMITED: %s", async (said) => {
		await installEmdash(`console.error(${JSON.stringify(said)});\nprocess.exit(1);\n`);

		await expect(cliMigrator.status(migration(projectDir))).rejects.toMatchObject({
			code: "RATE_LIMITED",
			message: expect.stringContaining(said),
		});
	});

	it("cuts the middle out of a long line emdash migrate printed, and keeps its end", async () => {
		await installEmdash(
			`console.error("Migration failed: " + "x".repeat(10_000) + ": no such table: posts");\nprocess.exit(1);\n`,
		);

		const failure = await cliMigrator
			.status(migration(projectDir))
			.catch((error: unknown) => error);

		expect(failure).toBeInstanceOf(Error);
		const { message } = failure as Error;
		expect(message).toMatch(
			/^emdash migrate failed: Migration failed: x+\.\.\.x+: no such table: posts$/,
		);
		expect(message.length).toBeLessThan(1_000);
	});

	it("hides a secret before it cuts a line, so the cut leaves no part of it", async () => {
		const secret = "proxy-password-0123456789abcdef";
		await installEmdash(
			`console.error("Migration failed: " + "x".repeat(270) + ${JSON.stringify(secret)} + "x".repeat(1_000));\nprocess.exit(1);\n`,
		);

		const failure = await cliMigrator
			.status({ ...migration(projectDir), redact: createRedactor([secret]) })
			.catch((error: unknown) => error);

		expect((failure as Error).message).toContain("[redacted]");
		expect((failure as Error).message).not.toContain(secret.slice(0, 12));
	});

	it.each([
		{
			place: "the middle of a long line",
			printed: `"x".repeat(1_000) + " HTTP 429 " + "x".repeat(1_000)`,
		},
		{
			place: "a line above a stack trace",
			printed: `"HTTP 429" + "\\n    at request (d1.mjs:1:1)".repeat(10)`,
		},
		{
			place: "a colour code",
			printed: `"HTTP " + String.fromCharCode(27) + "[31m429"`,
		},
	])(
		"finds the platform's rate limit in what the message leaves out: $place",
		async ({ printed }) => {
			await installEmdash(`console.error(${printed});\nprocess.exit(1);\n`);

			await expect(cliMigrator.status(migration(projectDir))).rejects.toMatchObject({
				code: "RATE_LIMITED",
			});
		},
	);

	it.each(["SIGINT", "SIGTERM", "SIGHUP"] as const)(
		"stops emdash migrate on %s, then passes the signal on",
		async (signal) => {
			const pidFile = join(projectDir, "migrate.pid");
			await installEmdash(
				`import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(pidFile)}, String(process.pid));\nsetTimeout(() => {}, 10_000);\n`,
			);
			const realKill = process.kill.bind(process);
			const kill = vi
				.spyOn(process, "kill")
				.mockImplementation((pid, sent) => (pid === process.pid ? true : realKill(pid, sent)));
			const signals = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
			const listeners = signals.map((name) => process.listenerCount(name));
			try {
				const migrating = cliMigrator.status(migration(projectDir));
				await vi.waitFor(() => expect(existsSync(pidFile)).toBe(true));
				const pid = Number(readFileSync(pidFile, "utf8"));

				process.emit(signal, signal);

				await expect(migrating).rejects.toThrow("emdash migrate failed");
				await vi.waitFor(() => expect(() => realKill(pid, 0)).toThrow());
				expect(kill).toHaveBeenCalledWith(process.pid, signal);
				expect(signals.map((name) => process.listenerCount(name))).toEqual(listeners);
			} finally {
				kill.mockRestore();
			}
		},
	);

	it.each([
		"Migration 0429_add_index failed after 429.1 ms: no such table",
		"Migration 0971_add_index failed after 971.4 ms in batch 3f2a429b-971c: no such table",
		"TypeError: Cannot read properties of undefined\n    at migrate (file:///app/node_modules/emdash/dist/cli.mjs:429:971)",
		"Total Upload: 429.12 KiB / gzip: 971.40 KiB\nVersion 3f2a429b-971c",
		"env.LOGIN_LIMITER (5 requests/60s)        Rate Limit",
		"Worker Startup Time: 429 ms",
		"Uploaded 971 files (12 already uploaded)",
		"Error: request failed\n    at file:///site/node_modules/wrangler/wrangler-dist/cli.mjs:429:15",
	])("reports any other failure with what emdash migrate printed: %s", async (said) => {
		await installEmdash(`console.error(${JSON.stringify(said)});\nprocess.exit(1);\n`);

		const failure = await cliMigrator
			.status(migration(projectDir))
			.catch((error: unknown) => error);

		expect(failure).not.toBeInstanceOf(FleetProviderError);
		expect(failure).toMatchObject({ message: `emdash migrate failed: ${said}` });
	});

	const STATUS_REPORT = `console.log(JSON.stringify({ target: { fingerprint: "db-1" }, pending: ["001_init"], executed: [] }));\n`;

	async function nestedProject(marker?: string): Promise<string> {
		const nested = join(projectDir, "sites", "shop");
		await mkdir(nested, { recursive: true });
		await writeFile(join(nested, "package.json"), JSON.stringify({ name: "shop" }));
		if (marker) await writeFile(join(nested, marker), "");
		return nested;
	}

	it("runs the emdash hoisted to the root of the project's workspace", async () => {
		await installEmdash(STATUS_REPORT);
		await writeFile(join(projectDir, "pnpm-lock.yaml"), "");
		const nested = await nestedProject();

		await expect(cliMigrator.status(migration(nested))).resolves.toEqual({
			pending: 1,
			names: ["001_init"],
			unknownApplied: [],
			fingerprint: "db-1",
		});
	});

	it.each(["package-lock.json", ".git"])(
		"doesn't run an emdash above the project's %s",
		async (marker) => {
			await installEmdash(STATUS_REPORT);
			const nested = await nestedProject(marker);

			await expect(cliMigrator.status(migration(nested))).rejects.toThrow(
				`${nested} has no \`emdash\` installed`,
			);
		},
	);
});
