import { Role } from "@emdash-cms/auth";
import { runCommand } from "citty";
import { consola } from "consola";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DELETE, GET, PUT } from "../../../src/astro/routes/api/admin/read-only.js";
import { siteCommand } from "../../../src/cli/commands/site.js";
import { turnReadOnlyOn } from "../../../src/cli/site/read-only.js";
import { describeError, withRetry, type TransferRuntime } from "../../../src/cli/site/shared.js";
import { EmDashApiError, type ReadOnlyStatus } from "../../../src/client/index.js";
import { READ_ONLY_OPTION } from "../../../src/read-only.js";
import {
	setupForDialectWithCollections,
	teardownForDialect,
	type DialectTestContext,
} from "../../utils/test-db.js";

type RouteContext = Parameters<typeof GET>[0];

const ADMIN_TOKEN = "ec_pat_admin";

function runtime(): TransferRuntime & { sleeps: number[]; notices: string[] } {
	const sleeps: number[] = [];
	const notices: string[] = [];
	return {
		sleeps,
		notices,
		reporter: { info: (message) => notices.push(message), warn: () => {} },
		retry: { attempts: 3, baseDelayMs: 1 },
		sleep: async (ms) => {
			sleeps.push(ms);
		},
	};
}

function status(overrides: Partial<ReadOnlyStatus> = {}): ReadOnlyStatus {
	return {
		enabled: true,
		message: null,
		enabledAt: "2026-10-28T10:02:41.000Z",
		enabledBy: { id: "admin-1", name: "Ada" },
		settled: true,
		activeEditors: [],
		...overrides,
	};
}

describe("emdash site read-only on", () => {
	it("polls until earlier writes have finished", async () => {
		const rt = runtime();
		const client = {
			readOnlyEnable: vi.fn(async () => status({ settled: false })),
			readOnlyStatus: vi
				.fn()
				.mockResolvedValueOnce(status({ settled: false }))
				.mockResolvedValueOnce(status({ settled: true, message: "Moving" })),
			readOnlyDisable: vi.fn(),
		};

		const result = await turnReadOnlyOn(client, "Moving", rt);

		expect(client.readOnlyEnable).toHaveBeenCalledWith("Moving");
		expect(client.readOnlyStatus).toHaveBeenCalledTimes(2);
		expect(result.settled).toBe(true);
		expect(rt.sleeps).toHaveLength(2);
		expect(rt.notices.length).toBeGreaterThan(0);
	});

	it("fails when the mode is turned off while it waits", async () => {
		const client = {
			readOnlyEnable: vi.fn(async () => status({ settled: false })),
			readOnlyStatus: vi.fn(async () => status({ enabled: false, settled: true })),
			readOnlyDisable: vi.fn(),
		};
		await expect(turnReadOnlyOn(client, null, runtime())).rejects.toMatchObject({
			code: "READ_ONLY_TURNED_OFF",
		});
	});
});

describe("SITE_READ_ONLY in emdash site", () => {
	const refused = () =>
		new EmDashApiError(503, "SITE_READ_ONLY", "This site is read-only", {
			message: "Moving hosts.\nBack \u001b[31mtomorrow\u202E.",
			enabledAt: "2026-10-28T10:02:41.000Z",
		});

	it("is not retried", async () => {
		const fn = vi.fn(async () => {
			throw refused();
		});
		await expect(withRetry(runtime(), "Exporting", fn)).rejects.toBeInstanceOf(EmDashApiError);
		expect(fn).toHaveBeenCalledTimes(1);
	});

	it("prints the administrator's message without terminal control or bidi characters", () => {
		const info = describeError(refused());
		expect(info.code).toBe("SITE_READ_ONLY");
		expect(info.message).toContain("emdash site read-only off");
		expect(info.message).toContain(
			"Message from the administrator: Moving hosts.\nBack [31mtomorrow.",
		);
	});

	it("prints no administrator's message when the response carries none", () => {
		const info = describeError(new EmDashApiError(503, "SITE_READ_ONLY", "This site is read-only"));
		expect(info.message).not.toContain("Message from the administrator");
	});
});

describe("emdash site read-only commands", () => {
	let ctx: DialectTestContext;
	let stdout: string[];
	let logs: string[];

	beforeEach(async () => {
		ctx = await setupForDialectWithCollections("sqlite");
		await ctx.db
			.insertInto("users")
			.values({
				id: "admin-1",
				email: "admin@example.com",
				name: "Ada Admin",
				role: Role.ADMIN,
				email_verified: 1,
				avatar_url: null,
				data: null,
			})
			.execute();
		vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
			const request = new Request(input, init);
			const route = { GET, PUT, DELETE }[request.method as "GET" | "PUT" | "DELETE"];
			if (!route || new URL(request.url).pathname !== "/_emdash/api/admin/read-only") {
				return new Response("Not found", { status: 404 });
			}
			const authorized = request.headers.get("Authorization") === `Bearer ${ADMIN_TOKEN}`;
			if (request.method !== "GET" && request.headers.get("X-EmDash-Request") !== "1") {
				return new Response("CSRF", { status: 403 });
			}
			return route({
				request,
				locals: {
					emdash: { db: ctx.db, config: {} },
					user: authorized ? { id: "admin-1", role: Role.ADMIN } : null,
					tokenScopes: authorized ? ["admin"] : undefined,
				},
			} as unknown as RouteContext);
		});
		stdout = [];
		logs = [];
		vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
			stdout.push(String(chunk));
			return true;
		});
		for (const level of ["log", "info", "success", "warn", "error"] as const) {
			vi.spyOn(consola, level).mockImplementation((...args: unknown[]) => {
				logs.push(args.map(String).join(" "));
			});
		}
		process.exitCode = undefined;
	});

	afterEach(async () => {
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
		process.exitCode = undefined;
		await teardownForDialect(ctx);
	});

	async function run(...args: string[]) {
		stdout.length = 0;
		logs.length = 0;
		await runCommand(siteCommand, {
			rawArgs: ["read-only", ...args, "--url", "https://cms.example.test", "--token", ADMIN_TOKEN],
		});
	}

	async function storedRows(): Promise<number> {
		const rows = await ctx.db
			.selectFrom("options")
			.select("name")
			.where("name", "=", READ_ONLY_OPTION)
			.execute();
		return rows.length;
	}

	it("turns the mode on with a message, reports it, and turns it off", async () => {
		await run("on", "--message", "Moving to a new account", "--json");
		expect(process.exitCode).toBeUndefined();
		expect(JSON.parse(stdout.join(""))).toMatchObject({
			enabled: true,
			message: "Moving to a new account",
			settled: true,
		});
		expect(await storedRows()).toBe(1);

		await run("status", "--json");
		expect(JSON.parse(stdout.join(""))).toMatchObject({
			enabled: true,
			enabledBy: { id: "admin-1", name: "Ada Admin" },
			activeEditors: [],
		});

		await run("off", "--json");
		expect(JSON.parse(stdout.join(""))).toMatchObject({ enabled: false });
		expect(await storedRows()).toBe(0);
	});

	it("prints the status for people", async () => {
		const originalIsTTY = process.stdout.isTTY;
		Object.defineProperty(process.stdout, "isTTY", { value: true, configurable: true });
		try {
			await run("on", "--message", "Back soon");
			await run("status");
		} finally {
			Object.defineProperty(process.stdout, "isTTY", { value: originalIsTTY, configurable: true });
		}
		expect(stdout.join("")).toBe("");
		expect(logs).toEqual(
			expect.arrayContaining([
				expect.stringMatching(/^Read-only mode is on since .* by Ada Admin \(admin-1\)\.$/),
				"  Message: Back soon",
				"No entries are open in the editor.",
			]),
		);
	});

	it("escapes terminal control characters in every field a server sends", async () => {
		const osc = "\u001b]52;c;cGF3bmVk\u0007";
		vi.stubGlobal("fetch", async () =>
			Response.json({
				success: true,
				data: {
					enabled: true,
					message: null,
					enabledAt: `2026-12-18${osc}`,
					enabledBy: { id: `admin${osc}`, name: "Ada" },
					settled: true,
					activeEditors: [
						{
							collection: `posts${osc}`,
							entryId: `01J${osc}`,
							locale: `en${osc}`,
							title: null,
							userId: "u1",
							userName: "Bea",
							acquiredAt: `2026-12-18${osc}`,
						},
					],
				},
			}),
		);
		const originalIsTTY = process.stdout.isTTY;
		Object.defineProperty(process.stdout, "isTTY", { value: true, configurable: true });
		try {
			await run("status");
		} finally {
			Object.defineProperty(process.stdout, "isTTY", { value: originalIsTTY, configurable: true });
		}
		const printed = logs.join("\n");
		expect(printed).toContain("Read-only mode is on");
		expect(printed).toContain("posts\\x1b]52;c;cGF3bmVk\\x07");
		expect(printed).not.toContain("\u001b");
		expect(printed).not.toContain("\u0007");
	});

	it("reports a validation error and exits with status 1", async () => {
		await run("on", "--message", "x".repeat(501), "--json");
		expect(process.exitCode).toBe(1);
		expect(JSON.parse(stdout.join(""))).toMatchObject({ error: { code: "VALIDATION_ERROR" } });
		expect(await storedRows()).toBe(0);
	});
});
