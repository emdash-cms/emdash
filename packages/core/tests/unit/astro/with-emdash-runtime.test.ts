/**
 * Tests for withEmDashRuntime() (#1887): the request-free runtime accessor
 * for queue consumers and scheduled() handlers.
 *
 * Covers the stateless-adapter fast path, the connection-backed adapter path
 * (event-scoped db in ALS + guaranteed commit/close), and error propagation.
 */

import type {
	Kysely,
	KyselyPlugin,
	PluginTransformQueryArgs,
	PluginTransformResultArgs,
	QueryResult,
	RootOperationNode,
	UnknownRow,
} from "kysely";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { RuntimeDependencies } from "../../../src/emdash-runtime.js";
import type { ResolvedPlugin } from "../../../src/plugins/types.js";

vi.mock("astro:middleware", () => ({
	defineMiddleware: (handler: unknown) => handler,
}));

const {
	MOCK_RUNTIME,
	mockCreateRoomHost,
	mockCreateRuntime,
	mockGetLastContentWriteAt,
	mockPluginProvider,
	pluginSource,
} = vi.hoisted(() => {
	const provider = vi.fn<() => ResolvedPlugin[]>(() => []);
	const runtime = {
		_marker: "runtime",
		shutdown: vi.fn(async () => {}),
		handlePluginApiRoute: vi.fn(async () => ({ success: true, data: { done: true } })),
		runScheduledTasks: vi.fn(async () => ({ published: [] })),
		ensurePluginStateFresh: vi.fn(async () => {}),
	};
	return {
		MOCK_RUNTIME: runtime,
		mockCreateRoomHost: vi.fn(() => null),
		mockCreateRuntime: vi.fn(async (_deps: RuntimeDependencies) => runtime),
		mockGetLastContentWriteAt: vi.fn(async () => 123_456),
		mockPluginProvider: provider,
		pluginSource: {
			current: provider as ResolvedPlugin[] | (() => ResolvedPlugin[]),
		},
	};
});

vi.mock(
	"virtual:emdash/config",
	() => ({
		default: {
			database: { config: { binding: "DB" } },
			auth: { mode: "none" },
		},
	}),
	{ virtual: true },
);

vi.mock(
	"virtual:emdash/dialect",
	() => ({
		createDialect: vi.fn(),
		createRequestScopedDb: vi.fn().mockReturnValue(null),
		createCoalescingDialect: undefined,
	}),
	{ virtual: true },
);

vi.mock("virtual:emdash/media-providers", () => ({ mediaProviders: [] }), { virtual: true });
vi.mock(
	"virtual:emdash/plugins",
	() => ({
		get plugins() {
			return pluginSource.current;
		},
	}),
	{ virtual: true },
);
vi.mock(
	"virtual:emdash/sandbox-runner",
	() => ({ createSandboxRunner: null, sandboxBypassed: false, sandboxEnabled: false }),
	{ virtual: true },
);
vi.mock("virtual:emdash/sandboxed-plugins", () => ({ sandboxedPlugins: [] }), { virtual: true });
vi.mock("virtual:emdash/storage", () => ({ createStorage: null }), { virtual: true });
vi.mock("virtual:emdash/wait-until", () => ({ waitUntil: undefined }), { virtual: true });
vi.mock("virtual:emdash/scheduler", () => ({ createScheduler: null }), { virtual: true });
vi.mock("virtual:emdash/rooms", () => ({ createRoomHost: mockCreateRoomHost }), {
	virtual: true,
});

vi.mock("../../../src/emdash-runtime.js", () => ({
	DB_INIT_DEADLINE_MS: 30_000,
	EmDashRuntime: {
		create: mockCreateRuntime,
	},
}));

vi.mock("../../../src/object-cache/index.js", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../../src/object-cache/index.js")>()),
	getLastContentWriteAt: mockGetLastContentWriteAt,
}));

import { createRequestScopedDb } from "virtual:emdash/dialect";

import { after } from "../../../src/after.js";
import { withEmDashRuntime } from "../../../src/astro/middleware.js";
import { shutdownRuntime } from "../../../src/astro/runtime-holder.js";
import {
	PREVIEW_SECRET_OPTION_KEY,
	_clearSecretsCacheForTesting,
	resolveSecretsCached,
} from "../../../src/config/secrets.js";
import { OptionsRepository } from "../../../src/database/repositories/options.js";
import type { Database } from "../../../src/database/types.js";
import { EmDashRuntime } from "../../../src/emdash-runtime.js";
import { getRequestContext, runWithContext } from "../../../src/request-context.js";
import { setupTestDatabase, teardownTestDatabase } from "../../utils/test-db.js";

const RUNTIME_HOLDER_KEY = Symbol.for("emdash:runtime-holder");

const SECRET_ENV_VARS = [
	"EMDASH_PREVIEW_SECRET",
	"PREVIEW_SECRET",
	"EMDASH_IP_SALT",
	"EMDASH_AUTH_SECRET",
	"AUTH_SECRET",
];

class QueryCountingPlugin implements KyselyPlugin {
	count = 0;

	transformQuery(args: PluginTransformQueryArgs): RootOperationNode {
		this.count += 1;
		return args.node;
	}

	transformResult(args: PluginTransformResultArgs): Promise<QueryResult<UnknownRow>> {
		return Promise.resolve(args.result);
	}
}

function scopedDbFromContext(): Kysely<Database> {
	// eslint-disable-next-line typescript/no-unsafe-type-assertion -- the event scope stores the adapter's handle
	return getRequestContext()?.db as Kysely<Database>;
}

describe("withEmDashRuntime (#1887)", () => {
	beforeEach(() => {
		// Reset the globalThis runtime singleton so each test builds fresh
		delete (globalThis as Record<symbol, unknown>)[RUNTIME_HOLDER_KEY];
		vi.mocked(createRequestScopedDb).mockReset().mockReturnValue(null);
		mockGetLastContentWriteAt.mockClear();
		mockPluginProvider.mockReset().mockReturnValue([]);
		pluginSource.current = mockPluginProvider;
		vi.mocked(EmDashRuntime.create)
			.mockReset()
			.mockResolvedValue(MOCK_RUNTIME as never);
		MOCK_RUNTIME.shutdown.mockClear();
		MOCK_RUNTIME.ensurePluginStateFresh.mockClear();
	});

	it("creates a fresh runtime after dev-server shutdown", async () => {
		expect(await withEmDashRuntime((runtime) => runtime)).toBe(MOCK_RUNTIME);
		await shutdownRuntime();
		expect(MOCK_RUNTIME.shutdown).toHaveBeenCalledOnce();

		const nextRuntime = { ...MOCK_RUNTIME, shutdown: vi.fn(async () => {}) };
		vi.mocked(EmDashRuntime.create).mockResolvedValueOnce(nextRuntime as never);
		expect(await withEmDashRuntime((runtime) => runtime)).toBe(nextRuntime);
		expect(EmDashRuntime.create).toHaveBeenCalledTimes(2);
		await shutdownRuntime();
	});

	it("shuts down an initialization that finishes after its dev server closes", async () => {
		let finishInit!: (runtime: typeof MOCK_RUNTIME) => void;
		vi.mocked(EmDashRuntime.create).mockReturnValueOnce(
			new Promise<typeof MOCK_RUNTIME>((resolve) => {
				finishInit = resolve;
			}) as never,
		);
		const callback = vi.fn();
		const oldRequest = withEmDashRuntime(callback);
		// Attach before closing to keep the expected rejection handled.
		const rejected = expect(oldRequest).rejects.toThrow("EmDash dev server has closed");
		await vi.waitFor(() => expect(EmDashRuntime.create).toHaveBeenCalledOnce());
		await shutdownRuntime();

		const nextRuntime = { ...MOCK_RUNTIME, shutdown: vi.fn(async () => {}) };
		vi.mocked(EmDashRuntime.create).mockResolvedValueOnce(nextRuntime as never);
		expect(await withEmDashRuntime((runtime) => runtime)).toBe(nextRuntime);
		finishInit(MOCK_RUNTIME);
		await rejected;
		expect(callback).not.toHaveBeenCalled();
		expect(MOCK_RUNTIME.shutdown).toHaveBeenCalledOnce();
		// The old initialization cannot replace the new server's singleton.
		expect(await withEmDashRuntime((runtime) => runtime)).toBe(nextRuntime);
		expect(EmDashRuntime.create).toHaveBeenCalledTimes(2);
		await shutdownRuntime();
	});

	it("activates the room host of the runtime it publishes, and shuts a superseded one's down", async () => {
		const withRooms = () => ({
			...MOCK_RUNTIME,
			stopCron: vi.fn(async () => {}),
			rooms: { activate: vi.fn(), shutdown: vi.fn(async () => {}) },
		});
		const superseded = withRooms();
		const current = withRooms();
		let finishInit!: (runtime: typeof superseded) => void;
		vi.mocked(EmDashRuntime.create)
			.mockReturnValueOnce(
				new Promise<typeof superseded>((resolve) => {
					finishInit = resolve;
				}) as never,
			)
			.mockResolvedValueOnce(current as never);

		const slow = withEmDashRuntime((runtime) => runtime);
		await vi.waitFor(() => expect(EmDashRuntime.create).toHaveBeenCalledOnce());
		const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 10 * 60_000);
		try {
			expect(await withEmDashRuntime((runtime) => runtime)).toBe(current);
			expect(current.rooms.activate).toHaveBeenCalledOnce();
		} finally {
			clock.mockRestore();
			finishInit(superseded);
			await slow;
			await shutdownRuntime();
		}

		expect(superseded.rooms.activate).not.toHaveBeenCalled();
		expect(superseded.rooms.shutdown).toHaveBeenCalledOnce();
		expect(vi.mocked(EmDashRuntime.create).mock.calls[0]![0].createRoomHost).toBe(
			mockCreateRoomHost,
		);
	});

	it("resolves a lazy plugin provider before creating the runtime", async () => {
		const resolvedPlugins = [{ id: "test-plugin" } as ResolvedPlugin];
		mockPluginProvider.mockReturnValue(resolvedPlugins);
		pluginSource.current = mockPluginProvider;

		await withEmDashRuntime(() => "ok");

		const deps = mockCreateRuntime.mock.calls[0]?.[0];
		expect(mockPluginProvider).toHaveBeenCalledOnce();
		expect(deps?.plugins).toBe(resolvedPlugins);
		expect(Array.isArray(deps?.plugins)).toBe(true);
		expect(typeof deps?.plugins).not.toBe("function");
	});

	it("passes legacy array-form plugins to the runtime", async () => {
		const legacyPlugins = [{ id: "legacy-plugin" } as ResolvedPlugin];
		pluginSource.current = legacyPlugins;

		await withEmDashRuntime(() => "ok");

		const deps = mockCreateRuntime.mock.calls[0]?.[0];
		expect(deps?.plugins).toBe(legacyPlugins);
		expect(Array.isArray(deps?.plugins)).toBe(true);
		expect(typeof deps?.plugins).not.toBe("function");
	});

	it("does not read the content-write marker for write workloads", async () => {
		await withEmDashRuntime(() => "ok");

		expect(mockGetLastContentWriteAt).not.toHaveBeenCalled();
		expect(createRequestScopedDb).toHaveBeenCalledWith(
			expect.objectContaining({ canUseCachedBinding: false }),
		);
	});

	it("passes the runtime to the callback and returns its result (stateless adapter)", async () => {
		const result = await withEmDashRuntime(async (runtime) => {
			expect(runtime).toBe(MOCK_RUNTIME);
			return "job-done";
		});
		expect(result).toBe("job-done");
	});

	it("supports a synchronous callback", async () => {
		await expect(withEmDashRuntime(() => 42)).resolves.toBe(42);
	});

	it("refreshes plugin state after establishing the event scope", async () => {
		const scopedDb = { _marker: "scoped" };
		vi.mocked(MOCK_RUNTIME.ensurePluginStateFresh).mockImplementationOnce(async () => {
			expect(getRequestContext()?.db).toBe(scopedDb);
		});
		vi.mocked(createRequestScopedDb).mockReturnValue({
			db: scopedDb as never,
			commit: vi.fn(),
			close: vi.fn(),
		});

		await withEmDashRuntime(() => "ok");

		expect(MOCK_RUNTIME.ensurePluginStateFresh).toHaveBeenCalledOnce();
	});

	it("runs the callback under the event-scoped db and commits/closes it", async () => {
		const commit = vi.fn();
		const close = vi.fn();
		const scopedDb = { _marker: "scoped" };
		vi.mocked(createRequestScopedDb).mockReturnValue({
			db: scopedDb as never,
			commit,
			close,
		});

		let dbSeenByCallback: unknown;
		const result = await withEmDashRuntime(async () => {
			dbSeenByCallback = getRequestContext()?.db;
			return "ok";
		});

		expect(result).toBe("ok");
		expect(dbSeenByCallback).toBe(scopedDb);
		expect(commit).toHaveBeenCalledTimes(1);
		expect(close).toHaveBeenCalledTimes(1);
		// The event context must not leak past the call
		expect(getRequestContext()).toBeUndefined();

		// The scope must be flagged as a write workload so connection-backed
		// adapters route queue jobs to the primary.
		const opts = vi.mocked(createRequestScopedDb).mock.calls[0]?.[0];
		expect(opts).toMatchObject({ isAuthenticated: false, isWrite: true });
	});

	it("still commits and closes the scoped db when the callback throws", async () => {
		const commit = vi.fn();
		const close = vi.fn();
		vi.mocked(createRequestScopedDb).mockReturnValue({
			db: { _marker: "scoped" } as never,
			commit,
			close,
		});

		await expect(
			withEmDashRuntime(async () => {
				throw new Error("job failed");
			}),
		).rejects.toThrow("job failed");

		expect(commit).toHaveBeenCalledTimes(1);
		expect(close).toHaveBeenCalledTimes(1);
	});

	it("does not finish an event before deferred work releases its scoped db", async () => {
		let release!: () => void;
		let returned = false;
		const close = vi.fn();
		vi.mocked(createRequestScopedDb).mockReturnValue({
			db: { _marker: "scoped" } as never,
			commit: vi.fn(),
			close,
		});

		const resultPromise = withEmDashRuntime(async () => {
			after(
				() =>
					new Promise<void>((resolve) => {
						release = resolve;
					}),
			);
			return "ok";
		}).then((result) => {
			returned = true;
			return result;
		});

		await vi.waitFor(() => expect(release).toBeTypeOf("function"));
		await Promise.resolve();
		expect(returned).toBe(false);
		expect(close).not.toHaveBeenCalled();

		release();
		await expect(resultPromise).resolves.toBe("ok");
		expect(close).toHaveBeenCalledTimes(1);
	});

	it("runs outside-request work under a close-less scoped db", async () => {
		const commit = vi.fn();
		const scopedDb = { _marker: "scoped" };
		vi.mocked(createRequestScopedDb).mockReturnValue({
			db: scopedDb as never,
			commit,
		});

		let dbSeenByCallback: unknown;
		await expect(
			withEmDashRuntime(() => {
				dbSeenByCallback = getRequestContext()?.db;
				return "ok";
			}),
		).resolves.toBe("ok");
		expect(dbSeenByCallback).toBe(scopedDb);
		expect(commit).toHaveBeenCalledOnce();
	});
});

// Requests get their handle from the same `createRequestScopedDb` wrapper as events.
describe("resolveSecretsCached with request-scoped databases", () => {
	let db: Kysely<Database>;

	beforeEach(async () => {
		delete (globalThis as Record<symbol, unknown>)[RUNTIME_HOLDER_KEY];
		for (const name of SECRET_ENV_VARS) vi.stubEnv(name, "");
		_clearSecretsCacheForTesting();
		db = await setupTestDatabase();
	});

	afterEach(async () => {
		vi.unstubAllEnvs();
		vi.mocked(createRequestScopedDb).mockReset();
		_clearSecretsCacheForTesting();
		await teardownTestDatabase(db);
	});

	it("reads the stored secrets once across handles for different events", async () => {
		const firstEvent = new QueryCountingPlugin();
		const secondEvent = new QueryCountingPlugin();
		vi.mocked(createRequestScopedDb)
			.mockReturnValueOnce({ db: db.withPlugin(firstEvent), commit: vi.fn() })
			.mockReturnValueOnce({ db: db.withPlugin(secondEvent), commit: vi.fn() });

		const first = await withEmDashRuntime(() => resolveSecretsCached(scopedDbFromContext()));
		const second = await withEmDashRuntime(() => resolveSecretsCached(scopedDbFromContext()));

		expect(firstEvent.count).toBeGreaterThan(0);
		expect(secondEvent.count).toBe(0);
		expect(second).toEqual(first);
	});

	it("resolves a database that other code puts in the request context on its own", async () => {
		vi.mocked(createRequestScopedDb).mockReturnValue({ db: db.withoutPlugins(), commit: vi.fn() });
		const configured = await withEmDashRuntime(() => resolveSecretsCached(scopedDbFromContext()));

		const otherDb = await setupTestDatabase();
		try {
			const other = await runWithContext({ editMode: false, db: otherDb }, () =>
				resolveSecretsCached(otherDb),
			);
			expect(other.previewSecret).not.toBe(configured.previewSecret);
			expect(other.previewSecret).toBe(
				await new OptionsRepository(otherDb).get<string>(PREVIEW_SECRET_OPTION_KEY),
			);
		} finally {
			await teardownTestDatabase(otherDb);
		}
	});
});
