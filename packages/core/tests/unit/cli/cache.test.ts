import { runCommand } from "citty";
import { consola } from "consola";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
	buildCacheInvalidatePayload,
	cacheCommand,
	extractCacheInvalidateFlags,
	formatCacheInvalidateSummary,
	parseEntryTarget,
	parseRawCacheInvalidateArgs,
} from "../../../src/cli/commands/cache.js";
import { parseHeadersFromArgv } from "../../../src/client/cf-access.js";
import { EmDashClient } from "../../../src/client/index.js";

describe("emdash cache invalidate CLI helpers", () => {
	it("collects repeatable flags in --flag value and --flag=value forms", () => {
		const raw = [
			"--entry",
			"posts/hello",
			"--entry=pages/about",
			"--path",
			"/",
			"--path=/blog",
			"--tag",
			"all",
			"--tag=emdash:media:hero.png",
		];
		const parsed = parseRawCacheInvalidateArgs(raw);
		expect(parsed.entries).toEqual(["posts/hello", "pages/about"]);
		expect(parsed.paths).toEqual(["/", "/blog"]);
		expect(parsed.tags).toEqual(["all", "emdash:media:hero.png"]);
	});

	it("throws on missing values, unknown options, short-flag = forms, and unexpected positionals", () => {
		expect(() => parseRawCacheInvalidateArgs(["--entry"])).toThrow("--entry requires a value");
		expect(() => parseRawCacheInvalidateArgs(["--entry", "--json"])).toThrow(
			"--entry requires a value",
		);
		expect(() => parseRawCacheInvalidateArgs(["--tag", "--no-all"])).toThrow(
			"--tag requires a value",
		);
		expect(() => parseRawCacheInvalidateArgs(["--tag", "--typo"])).toThrow(
			"--tag requires a value",
		);
		expect(() => parseRawCacheInvalidateArgs(["--url="])).toThrow("--url requires a value");
		expect(() => parseRawCacheInvalidateArgs(["--token="])).toThrow("--token requires a value");
		expect(() => parseRawCacheInvalidateArgs(["--header="])).toThrow("--header requires a value");
		expect(() => parseRawCacheInvalidateArgs(["-u="])).toThrow("Unknown option: -u");
		expect(() => parseRawCacheInvalidateArgs(["-u=https://cms.example.test"])).toThrow(
			"Unknown option: -u",
		);
		expect(() => parseRawCacheInvalidateArgs(["--all=maybe"])).toThrow(
			'Invalid value for --all: expected "true" or "false"',
		);
		expect(() => parseRawCacheInvalidateArgs(["--typo"])).toThrow("Unknown option: --typo");
		expect(() => parseRawCacheInvalidateArgs(["--all", "false"])).toThrow(
			"Unexpected argument: false",
		);
		expect(() => parseRawCacheInvalidateArgs(["--tag", "all", "extra"])).toThrow(
			"Unexpected argument: extra",
		);
		expect(() => parseRawCacheInvalidateArgs(["--path", "/blog", "--", "--tag", "all"])).toThrow(
			"Unexpected argument: --tag",
		);
		expect(parseRawCacheInvalidateArgs(["--all=true", "--tag", "all"])).toEqual({
			entries: [],
			paths: [],
			tags: ["all"],
			locale: undefined,
			all: true,
		});
		expect(parseRawCacheInvalidateArgs(["--all=false", "--tag", "all"])).toEqual({
			entries: [],
			paths: [],
			tags: ["all"],
			locale: undefined,
			all: false,
		});
		expect(parseRawCacheInvalidateArgs(["--tag=--no-all"])).toEqual({
			entries: [],
			paths: [],
			tags: ["--no-all"],
			locale: undefined,
			all: false,
		});
		expect(parseRawCacheInvalidateArgs(["--tag", "all", "--no-json=false"])).toEqual({
			entries: [],
			paths: [],
			tags: ["all"],
			locale: undefined,
			all: false,
			json: true,
		});
		expect(parseRawCacheInvalidateArgs(["--tag", "all", "--no-json", "--json"])).toEqual({
			entries: [],
			paths: [],
			tags: ["all"],
			locale: undefined,
			all: false,
			json: true,
		});
		expect(() => parseRawCacheInvalidateArgs(["--entry", "posts/a", "--locale"])).toThrow(
			"--locale requires a value",
		);
		expect(() => parseRawCacheInvalidateArgs(["--entry", "posts/a", "--locale="])).toThrow(
			"--locale requires a value",
		);
		expect(() =>
			parseRawCacheInvalidateArgs(["--path", "/blog", "--header", "--tag", "--", "--tag", "all"]),
		).toThrow("--header requires a value");
		expect(
			parseRawCacheInvalidateArgs(["--path", "/blog", "--header", "X-Custom: 1", "--"]),
		).toEqual({
			entries: [],
			paths: ["/blog"],
			tags: [],
			locale: undefined,
			all: false,
		});

		const originalArgv = process.argv;
		try {
			process.argv = [
				"node",
				"emdash",
				"cache",
				"invalidate",
				"-H",
				"X-Before: 1",
				"--",
				"-H",
				"X-After: 2",
			];
			expect(parseHeadersFromArgv()).toEqual(["X-Before: 1"]);
		} finally {
			process.argv = originalArgv;
		}
	});

	it("parses entry targets and rejects malformed values", () => {
		expect(parseEntryTarget("posts/hello-world")).toEqual({
			collection: "posts",
			id: "hello-world",
		});
		expect(parseEntryTarget("posts/hallo-welt", "de")).toEqual({
			collection: "posts",
			id: "hallo-welt",
			locale: "de",
		});
		expect(parseEntryTarget("posts/nested/slug")).toEqual({
			collection: "posts",
			id: "nested/slug",
		});
		expect(() => parseEntryTarget("posts")).toThrow("Invalid --entry value");
		expect(() => parseEntryTarget("/hello")).toThrow("Invalid --entry value");
		expect(() => parseEntryTarget("posts/")).toThrow("Invalid --entry value");
	});

	it("builds payloads for entries, paths, tags, and --all", () => {
		expect(
			buildCacheInvalidatePayload({
				entries: ["posts/hello-world"],
				paths: ["/blog"],
				tags: ["all"],
				locale: "de",
				all: false,
			}),
		).toEqual({
			entries: [{ collection: "posts", id: "hello-world", locale: "de" }],
			paths: ["/blog"],
			tags: ["all"],
		});

		expect(
			buildCacheInvalidatePayload({
				entries: [],
				paths: [],
				tags: [],
				all: true,
			}),
		).toEqual({ all: true });
	});

	it("rejects empty targets, --all combined with targets, and --locale without --entry", () => {
		expect(() =>
			buildCacheInvalidatePayload({ entries: [], paths: [], tags: [], all: false }),
		).toThrow("Specify at least one");

		expect(() =>
			buildCacheInvalidatePayload({ entries: ["posts/a"], paths: [], tags: [], all: true }),
		).toThrow("--all cannot be combined");

		expect(() =>
			buildCacheInvalidatePayload({
				entries: [],
				paths: ["/blog"],
				tags: [],
				locale: "de",
				all: false,
			}),
		).toThrow("--locale can only be used with --entry");

		expect(() =>
			buildCacheInvalidatePayload({
				entries: [],
				paths: [],
				tags: [],
				locale: "de",
				all: true,
			}),
		).toThrow("--locale can only be used with --entry");
	});

	it("extracts repeated flags from rawArgs", () => {
		const extracted = extractCacheInvalidateFlags(
			{ entry: "pages/about", locale: "en", all: false },
			["--entry", "posts/hello", "--entry", "pages/about", "--locale", "en"],
		);
		expect(extracted).toEqual({
			entries: ["posts/hello", "pages/about"],
			paths: [],
			tags: [],
			locale: "en",
			all: false,
		});
	});

	it("formats summary output for configured and unconfigured sites", () => {
		expect(
			formatCacheInvalidateSummary({
				routeCache: "not_configured",
				objectCache: "not_configured",
				tags: [],
				paths: ["/blog", "/blog/"],
			}),
		).toEqual(["No route cache or object cache is configured on this site."]);

		expect(
			formatCacheInvalidateSummary({
				routeCache: "invalidated",
				objectCache: "not_configured",
				tags: ["posts", "01ABC"],
				paths: ["/blog", "/blog/"],
			}),
		).toEqual([
			"Route cache: invalidated",
			"Object cache: not_configured",
			"Tags (2): posts, 01ABC",
			"Paths (2): /blog, /blog/",
		]);

		expect(() =>
			formatCacheInvalidateSummary({
				routeCache: "invalidated",
				objectCache: "\u001b]52;c;dGVzdA==\u0007" as "invalidated",
				tags: [],
				paths: [],
			}),
		).toThrow("Invalid cache invalidation response");
	});
});

describe("EmDashClient.invalidateCache and cacheCommand execution", () => {
	afterEach(() => {
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
	});

	it("rejects unexpected status strings or malformed response payloads from EmDashClient.invalidateCache", async () => {
		const client = new EmDashClient({ baseUrl: "https://cms.example.test", token: "tok_123" });
		const invalidPayloads = [
			null,
			{
				routeCache: "\u001b[31minvalidated\u001b[0m",
				objectCache: "not_requested",
				tags: [],
				paths: [],
			},
			{ routeCache: "invalidated", objectCache: "\u001b]52;c;dGVzdA==\u0007", tags: [], paths: [] },
			{ routeCache: "invalidated", objectCache: "not_requested", tags: [123], paths: [] },
			{ routeCache: "invalidated", objectCache: "not_requested", tags: [], paths: "not-an-array" },
		];

		for (const data of invalidPayloads) {
			vi.stubGlobal(
				"fetch",
				vi.fn(
					async () =>
						new Response(JSON.stringify({ data }), {
							status: 200,
							headers: { "Content-Type": "application/json" },
						}),
				),
			);
			await expect(client.invalidateCache({ tags: ["all"] })).rejects.toThrow(
				"Invalid cache invalidation response",
			);
		}
	});

	it("sends POST /_emdash/api/settings/cache/invalidate from EmDashClient", async () => {
		const seen: Array<{ url: string; method: string; body: string }> = [];
		vi.stubGlobal(
			"fetch",
			vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
				const request = input instanceof Request ? input : new Request(input, init);
				seen.push({
					url: request.url,
					method: request.method,
					body: await request.text(),
				});
				return new Response(
					JSON.stringify({
						data: {
							routeCache: "invalidated",
							objectCache: "not_configured",
							tags: ["posts", "01ABC"],
							paths: [],
						},
					}),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				);
			}),
		);

		const client = new EmDashClient({ baseUrl: "https://cms.example.test", token: "tok_123" });
		const result = await client.invalidateCache({
			entries: [{ collection: "posts", id: "hello-world" }],
		});

		expect(result).toEqual({
			routeCache: "invalidated",
			objectCache: "not_configured",
			tags: ["posts", "01ABC"],
			paths: [],
		});
		expect(seen).toHaveLength(1);
		expect(seen[0]?.url).toBe("https://cms.example.test/_emdash/api/settings/cache/invalidate");
		expect(seen[0]?.method).toBe("POST");
		expect(JSON.parse(seen[0]?.body ?? "{}")).toEqual({
			entries: [{ collection: "posts", id: "hello-world" }],
		});
	});

	it("prints --json output and exits with code 1 when the API request fails", async () => {
		const stdoutWrites: string[] = [];
		vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
			stdoutWrites.push(String(chunk));
			return true;
		});

		vi.stubGlobal(
			"fetch",
			vi.fn(
				async () =>
					new Response(
						JSON.stringify({
							data: {
								routeCache: "invalidated",
								objectCache: "not_configured",
								tags: ["all"],
								paths: [],
							},
						}),
						{ status: 200, headers: { "Content-Type": "application/json" } },
					),
			),
		);

		const invalidate = cacheCommand.subCommands?.invalidate;
		if (!invalidate || typeof invalidate === "function" || !("run" in invalidate)) {
			throw new Error("Expected invalidate subcommand");
		}
		const run = invalidate.run;
		if (!run) throw new Error("Expected run function");

		await run({
			args: {
				_: [],
				tag: "all",
				url: "https://cms.example.test",
				token: "tok_123",
				json: true,
			},
			rawArgs: [
				"--tag",
				"all",
				"--url",
				"https://cms.example.test",
				"--token",
				"tok_123",
				"--json",
			],
			cmd: invalidate,
			data: undefined,
		});

		expect(JSON.parse(stdoutWrites.join(""))).toEqual({
			routeCache: "invalidated",
			objectCache: "not_configured",
			tags: ["all"],
			paths: [],
		});

		// Failure case: sets non-zero exitCode with machine-readable code and details in --json mode
		stdoutWrites.length = 0;
		const previousExitCode = process.exitCode;
		process.exitCode = undefined;

		vi.stubGlobal(
			"fetch",
			vi.fn(
				async () =>
					new Response(
						JSON.stringify({
							error: {
								code: "CACHE_INVALIDATE_FAILED",
								message: "Route cache invalidation failed",
								details: { partial: true, completedPurges: 1 },
							},
						}),
						{ status: 500, headers: { "Content-Type": "application/json" } },
					),
			),
		);

		try {
			await run({
				args: {
					_: [],
					all: true,
					url: "https://cms.example.test",
					token: "tok_123",
					json: true,
				},
				rawArgs: ["--all", "--url", "https://cms.example.test", "--token", "tok_123", "--json"],
				cmd: invalidate,
				data: undefined,
			});

			expect(process.exitCode).toBe(1);
			expect(JSON.parse(stdoutWrites.join(""))).toEqual({
				error: {
					code: "CACHE_INVALIDATE_FAILED",
					message: "Route cache invalidation failed",
					details: { partial: true, completedPurges: 1 },
				},
			});
		} finally {
			process.exitCode = previousExitCode;
		}
	});

	it("runs through citty runCommand, honors TTY json flags, and makes no HTTP call on invalid flags", async () => {
		const sentBodies: string[] = [];
		const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
			if (typeof init?.body === "string") {
				sentBodies.push(init.body);
			} else if (_input instanceof Request) {
				sentBodies.push(await _input.text());
			}
			return new Response(
				JSON.stringify({
					data: {
						routeCache: "invalidated",
						objectCache: "not_requested",
						tags: [],
						paths: ["/blog", "/blog/"],
					},
				}),
				{ status: 200, headers: { "Content-Type": "application/json" } },
			);
		});
		vi.stubGlobal("fetch", fetchMock);
		const stdoutWrites: string[] = [];
		vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
			stdoutWrites.push(String(chunk));
			return true;
		});

		const originalIsTTY = process.stdout.isTTY;
		const previousExitCode = process.exitCode;
		const consolaLogSpy = vi.spyOn(consola, "log").mockImplementation(() => {});
		const consolaErrorSpy = vi.spyOn(consola, "error").mockImplementation(() => {});
		Object.defineProperty(process.stdout, "isTTY", { value: true, configurable: true });
		try {
			for (const jsonFlags of [["--json=true"], ["--no-json=false"], ["--no-json", "--json"]]) {
				stdoutWrites.length = 0;
				consolaLogSpy.mockClear();
				await runCommand(cacheCommand, {
					rawArgs: [
						"invalidate",
						"--path",
						"/blog",
						"--url",
						"https://cms.example.test",
						"--token",
						"tok_123",
						...jsonFlags,
					],
				});
				expect(JSON.parse(stdoutWrites.join(""))).toEqual({
					routeCache: "invalidated",
					objectCache: "not_requested",
					tags: [],
					paths: ["/blog", "/blog/"],
				});
				expect(consolaLogSpy).not.toHaveBeenCalled();
			}

			for (const textFlags of [["--json=false"], ["--no-json=true"], ["--json", "--no-json"]]) {
				stdoutWrites.length = 0;
				consolaLogSpy.mockClear();
				await runCommand(cacheCommand, {
					rawArgs: [
						"invalidate",
						"--path",
						"/blog",
						"--url",
						"https://cms.example.test",
						"--token",
						"tok_123",
						...textFlags,
					],
				});
				expect(stdoutWrites.join("")).toBe("");
				expect(consolaLogSpy).toHaveBeenCalledWith("Route cache: invalidated");
				expect(consolaLogSpy).toHaveBeenCalledWith("Paths (2): /blog, /blog/");
			}

			// TTY error path: escapes ANSI control sequences in text mode and keeps JSON in json mode
			stdoutWrites.length = 0;
			consolaErrorSpy.mockClear();
			process.exitCode = undefined;
			await runCommand(cacheCommand, {
				rawArgs: [
					"invalidate",
					"--all",
					"\u001b[31mred",
					"--url",
					"https://cms.example.test",
					"--token",
					"tok_123",
					"--json=false",
				],
			});
			expect(process.exitCode).toBe(1);
			expect(stdoutWrites.join("")).toBe("");
			expect(consolaErrorSpy).toHaveBeenCalledWith("Unexpected argument: \\x1b[31mred");

			stdoutWrites.length = 0;
			consolaErrorSpy.mockClear();
			process.exitCode = undefined;
			await runCommand(cacheCommand, {
				rawArgs: [
					"invalidate",
					"--all",
					"\u001b[31mred",
					"--url",
					"https://cms.example.test",
					"--token",
					"tok_123",
					"--no-json=false",
				],
			});
			expect(process.exitCode).toBe(1);
			expect(JSON.parse(stdoutWrites.join(""))).toEqual({
				error: { message: "Unexpected argument: \u001b[31mred" },
			});
			expect(consolaErrorSpy).not.toHaveBeenCalled();
		} finally {
			Object.defineProperty(process.stdout, "isTTY", { value: originalIsTTY, configurable: true });
			process.exitCode = previousExitCode;
		}

		expect(fetchMock).toHaveBeenCalledTimes(6);
		expect(JSON.parse(sentBodies[0] ?? "{}")).toEqual({ paths: ["/blog"] });

		const invalidCases = [
			[
				"invalidate",
				"--entry",
				"posts/hello",
				"--locale",
				"--url",
				"https://cms.example.test",
				"--token",
				"tok_123",
				"--json",
			],
			[
				"invalidate",
				"--tag",
				"--path=/blog",
				"--url",
				"https://cms.example.test",
				"--token",
				"tok_123",
			],
			[
				"invalidate",
				"--tag",
				"--no-all",
				"--url",
				"https://cms.example.test",
				"--token",
				"tok_123",
			],
			["invalidate", "--tag", "--typo", "--url", "https://cms.example.test", "--token", "tok_123"],
			["invalidate", "--all=true", "--tag", "all", "--url", "https://cms.example.test"],
			["invalidate", "--all", "false", "--url", "https://cms.example.test", "--token", "tok_123"],
			["invalidate", "--all", "typo", "--url", "https://cms.example.test", "--token", "tok_123"],
			[
				"invalidate",
				"--tag",
				"all",
				"extra-arg",
				"--url",
				"https://cms.example.test",
				"--token",
				"tok_123",
			],
			[
				"invalidate",
				"--path",
				"/blog",
				"--url",
				"https://cms.example.test",
				"--token",
				"tok_123",
				"--",
				"--tag",
				"all",
			],
			["invalidate", "--tag", "all", "--url="],
			["invalidate", "--tag", "all", "-u=https://cms.example.test"],
			["invalidate", "--tag", "all", "--url", "https://cms.example.test", "--token="],
			["invalidate", "--tag", "all", "--url", "https://cms.example.test", "--header="],
			["invalidate", "--url", "--", "--tag", "all"],
		];

		fetchMock.mockClear();
		try {
			for (const rawArgs of invalidCases) {
				process.exitCode = undefined;
				await runCommand(cacheCommand, { rawArgs });
				expect(process.exitCode).toBe(1);
				expect(fetchMock).not.toHaveBeenCalled();
			}

			// -H=Key:Value short-flag inline header form passes through to the request
			const receivedHeaders: Array<Headers> = [];
			fetchMock.mockImplementationOnce(async (input: RequestInfo | URL, init?: RequestInit) => {
				const headers =
					init?.headers !== undefined
						? new Headers(init.headers)
						: input instanceof Request
							? input.headers
							: new Headers();
				receivedHeaders.push(headers);
				return new Response(
					JSON.stringify({
						data: {
							routeCache: "invalidated",
							objectCache: "not_requested",
							tags: ["all"],
							paths: [],
						},
					}),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				);
			});
			const previousArgv = process.argv;
			process.argv = [
				"node",
				"emdash",
				"cache",
				"invalidate",
				"--tag",
				"all",
				"--url",
				"https://cms.example.test",
				"--token",
				"tok_123",
				"-H=X-Custom-Header: custom-val",
			];
			try {
				process.exitCode = undefined;
				await runCommand(cacheCommand, {
					rawArgs: [
						"invalidate",
						"--tag",
						"all",
						"--url",
						"https://cms.example.test",
						"--token",
						"tok_123",
						"-H=X-Custom-Header: custom-val",
					],
				});
				expect(process.exitCode).toBeUndefined();
				expect(receivedHeaders).toHaveLength(1);
				expect(receivedHeaders[0]?.get("X-Custom-Header")).toBe("custom-val");
			} finally {
				process.argv = previousArgv;
			}
		} finally {
			process.exitCode = previousExitCode;
		}
	});
});
