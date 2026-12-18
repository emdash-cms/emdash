import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("virtual:emdash/wait-until", () => ({ waitUntil: undefined }), { virtual: true });

import { decode, encode } from "../../src/object-cache/codec.js";
import {
	__setObjectCacheBackendForTests,
	__setObjectCacheBackendInitForTests,
	CacheNamespace,
	cachedQuery,
	cachedQueryWithEpochs,
	coalesceObjectCacheWrites,
	contentNamespaces,
	deferObjectCacheInvalidations,
	getLastContentWriteAt,
	invalidateCollectionCache,
	invalidateCommentObjectCache,
	invalidateObjectCache,
	type ObjectCacheBackend,
} from "../../src/object-cache/index.js";
import { createObjectCache as createMemoryCache } from "../../src/object-cache/memory.js";
import { runWithContext } from "../../src/request-context.js";

/** Flush the microtask + macrotask queue so deferred `after()` writes land. */
async function flush(): Promise<void> {
	await new Promise((r) => setTimeout(r, 0));
}

function neverSettles<T>(): Promise<T> {
	return new Promise(() => {});
}

function withTestDeadline<T>(promise: Promise<T>, ms = 200): Promise<T> {
	let timer: ReturnType<typeof setTimeout>;
	const timeout = new Promise<never>((_resolve, reject) => {
		timer = setTimeout(() => reject(new Error("test deadline exceeded")), ms);
	});
	return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

const globalState = globalThis as Record<symbol, unknown>;

/** A simple in-memory backend with call spies, isolated per test. */
function spyBackend(): ObjectCacheBackend & { store: Map<string, string> } {
	const store = new Map<string, string>();
	return {
		store,
		get: vi.fn((key: string) => Promise.resolve(store.get(key) ?? null)),
		set: vi.fn((key: string, value: string) => {
			store.set(key, value);
			return Promise.resolve();
		}),
		delete: vi.fn((key: string) => {
			store.delete(key);
			return Promise.resolve();
		}),
	};
}

describe("object-cache codec", () => {
	it("round-trips primitives, arrays, and nested objects", () => {
		const value = { a: 1, b: "two", c: [3, 4], d: { e: true, f: null } };
		expect(decode(encode(value))).toEqual(value);
	});

	it("preserves Date instances", () => {
		const value = { createdAt: new Date("2024-01-02T03:04:05.678Z"), nested: { d: new Date(0) } };
		const decoded = decode(encode(value)) as typeof value;
		expect(decoded.createdAt).toBeInstanceOf(Date);
		expect(decoded.createdAt.toISOString()).toBe("2024-01-02T03:04:05.678Z");
		expect(decoded.nested.d).toBeInstanceOf(Date);
	});

	it("drops functions and symbol-keyed properties (not JSON-representable)", () => {
		const sym = Symbol("hidden");
		const value: Record<string, unknown> = { keep: 1, fn: () => 42 };
		Object.defineProperty(value, sym, { value: "x", enumerable: false });
		const decoded = decode(encode(value)) as Record<string, unknown>;
		expect(decoded).toEqual({ keep: 1 });
	});

	it("returns undefined for malformed input (treated as a miss)", () => {
		expect(decode("not json{")).toBeUndefined();
	});

	it("does not collapse a multi-key user object that carries the date tag", () => {
		const value = { meta: { $$emdashDate: "not actually a date marker", other: 1 } };
		expect(decode(encode(value))).toEqual(value);
	});
});

describe("memory backend", () => {
	it("stores and retrieves values", async () => {
		const cache = createMemoryCache({ maxEntries: 10 });
		await cache.set("k", "v");
		expect(await cache.get("k")).toBe("v");
	});

	it("returns null after delete", async () => {
		const cache = createMemoryCache({});
		await cache.set("k", "v");
		await cache.delete("k");
		expect(await cache.get("k")).toBeNull();
	});

	it("expires entries past their TTL", async () => {
		const cache = createMemoryCache({});
		await cache.set("k", "v", 1);
		expect(await cache.get("k")).toBe("v");
		vi.spyOn(Date, "now").mockReturnValue(Date.now() + 2000);
		expect(await cache.get("k")).toBeNull();
		vi.restoreAllMocks();
	});
});

describe("cachedQuery", () => {
	beforeEach(() => {
		__setObjectCacheBackendForTests(spyBackend(), { revalidate: 1000, defaultTtl: 3600 });
	});
	afterEach(() => {
		__setObjectCacheBackendForTests(null);
	});

	it("passes through to load when no backend is configured", async () => {
		__setObjectCacheBackendForTests(null);
		const load = vi.fn(() => Promise.resolve({ n: 1 }));
		const result = await cachedQuery({ namespace: "t", key: "k", load });
		expect(result).toEqual({ n: 1 });
		expect(load).toHaveBeenCalledTimes(1);
	});

	it("loads from the database while a route-cache response is being filled", async () => {
		const staleLoad = vi.fn(() => Promise.resolve({ title: "Before publish" }));
		await cachedQuery({ namespace: "content:v2:posts", key: "list", load: staleLoad });
		await flush();

		const freshLoad = vi.fn(() => Promise.resolve({ title: "After publish" }));
		const result = await runWithContext({ editMode: false, routeCacheFill: true }, () =>
			cachedQuery({ namespace: "content:v2:posts", key: "list", load: freshLoad }),
		);

		expect(result).toEqual({ title: "After publish" });
		expect(freshLoad).toHaveBeenCalledTimes(1);
	});

	it("serves the second call from cache without calling load", async () => {
		const load = vi.fn(() => Promise.resolve({ n: Math.random() }));
		const first = await cachedQuery({ namespace: "t", key: "k", load });
		await flush(); // let the deferred set land
		const second = await cachedQuery({ namespace: "t", key: "k", load });
		expect(second).toEqual(first);
		expect(load).toHaveBeenCalledTimes(1);
	});

	it("preserves Date values through the cache round-trip", async () => {
		const load = vi.fn(() => Promise.resolve({ when: new Date("2025-06-01T00:00:00.000Z") }));
		await cachedQuery({ namespace: "t", key: "d", load });
		await flush();
		const hit = await cachedQuery<{ when: Date }>({ namespace: "t", key: "d", load });
		expect(hit.when).toBeInstanceOf(Date);
		expect(hit.when.toISOString()).toBe("2025-06-01T00:00:00.000Z");
		expect(load).toHaveBeenCalledTimes(1);
	});

	it("does not cache values rejected by `cacheable`", async () => {
		const load = vi.fn(() => Promise.resolve({ ok: false }));
		await cachedQuery({ namespace: "t", key: "e", load, cacheable: (v) => v.ok });
		await flush();
		await cachedQuery({ namespace: "t", key: "e", load, cacheable: (v) => v.ok });
		expect(load).toHaveBeenCalledTimes(2);
	});

	it("bypasses the cache in edit mode", async () => {
		const load = vi.fn(() => Promise.resolve({ n: 1 }));
		await runWithContext({ editMode: true }, async () => {
			await cachedQuery({ namespace: "t", key: "k", load });
			await cachedQuery({ namespace: "t", key: "k", load });
		});
		expect(load).toHaveBeenCalledTimes(2);
	});

	it.each([false, true])(
		"isolates draft-mode query results from a shared cache (warm: %s)",
		async (warm) => {
			const publicLoad = vi.fn(async () => ({ title: "Published" }));
			const draftLoad = vi.fn(async () => ({ title: "Draft with code block" }));
			const query = { namespace: "site:posts", key: "post-summary" };
			if (warm) {
				await cachedQuery({ ...query, load: publicLoad });
				await flush();
			}

			const draft = await runWithContext({ editMode: false, draftMode: true }, () =>
				cachedQuery({ ...query, load: draftLoad }),
			);
			await flush();
			const publicResult = await runWithContext({ editMode: false }, () =>
				cachedQuery({ ...query, load: publicLoad }),
			);

			expect(draft).toEqual({ title: "Draft with code block" });
			expect(publicResult).toEqual({ title: "Published" });
			expect(draftLoad).toHaveBeenCalledTimes(1);
			expect(publicLoad).toHaveBeenCalledTimes(1);
		},
	);

	it("bypasses the cache for preview requests", async () => {
		const load = vi.fn(() => Promise.resolve({ n: 1 }));
		await runWithContext(
			{ editMode: false, preview: { collection: "posts", id: "1" } },
			async () => {
				await cachedQuery({ namespace: "t", key: "k", load });
				await cachedQuery({ namespace: "t", key: "k", load });
			},
		);
		expect(load).toHaveBeenCalledTimes(2);
	});

	it("reloads after the namespace is invalidated", async () => {
		const load = vi.fn(() => Promise.resolve({ n: Math.random() }));
		await cachedQuery({ namespace: "posts", key: "k", load });
		await flush();
		await cachedQuery({ namespace: "posts", key: "k", load });
		expect(load).toHaveBeenCalledTimes(1);

		invalidateObjectCache("posts");
		await flush();

		await cachedQuery({ namespace: "posts", key: "k", load });
		expect(load).toHaveBeenCalledTimes(2);
	});

	it("invalidates when any namespace in a multi-namespace key is bumped", async () => {
		const load = vi.fn(() => Promise.resolve({ n: Math.random() }));
		const ns = ["content:posts", "bylines", "taxonomies"];
		await cachedQuery({ namespace: ns, key: "k", load });
		await flush();
		await cachedQuery({ namespace: ns, key: "k", load });
		expect(load).toHaveBeenCalledTimes(1);

		// Bump only the shared bylines namespace.
		invalidateObjectCache("bylines");
		await flush();

		await cachedQuery({ namespace: ns, key: "k", load });
		expect(load).toHaveBeenCalledTimes(2);
	});

	it("reports the epochs it reads under before loading, and on a hit", async () => {
		invalidateObjectCache("bylines");
		const reported: (readonly number[])[] = [];
		const load = vi.fn(() => {
			expect(reported).toHaveLength(1);
			return Promise.resolve({ n: 1 });
		});
		const read = () =>
			cachedQueryWithEpochs({
				namespace: ["posts", "bylines"],
				key: "k",
				load,
				onEpochs: (epochs) => {
					reported.push(epochs);
				},
			});

		await read();
		await flush();
		await read();

		expect(load).toHaveBeenCalledTimes(1);
		expect(reported).toHaveLength(2);
		expect(reported[0]?.[0]).toBe(0);
		expect(reported[0]?.[1]).toBeGreaterThan(0);
		expect(reported[1]).toEqual(reported[0]);
	});

	it("does not let a stale in-flight epoch read clobber a concurrent invalidation", async () => {
		// An epoch read started before an invalidation must not, on resolving with
		// the pre-bump backend value, lower the freshly-bumped local epoch — that
		// would resurrect the values the invalidation just orphaned.
		const store = new Map<string, string>();
		let releaseEpoch: ((v: string | null) => void) | undefined;
		let gate = false;
		const backend: ObjectCacheBackend = {
			get: (key) => {
				if (gate && key.includes(":epoch:")) {
					return new Promise<string | null>((resolve) => {
						releaseEpoch = resolve;
					});
				}
				return Promise.resolve(store.get(key) ?? null);
			},
			set: (key, value) => {
				store.set(key, value);
				return Promise.resolve();
			},
			delete: (key) => {
				store.delete(key);
				return Promise.resolve();
			},
		};
		__setObjectCacheBackendForTests(backend, { revalidate: 0, defaultTtl: 3600 });

		const load = vi.fn(() => Promise.resolve({ n: Math.random() }));

		// Prime: value stored under epoch 0.
		const primed = await cachedQuery({ namespace: "posts", key: "k", load });
		await flush();

		// Start a query whose epoch read parks in flight.
		gate = true;
		const inflight = cachedQuery({ namespace: "posts", key: "k", load });
		await flush();

		// Invalidate mid-flight: bumps the local epoch above 0.
		invalidateObjectCache("posts");

		// The parked epoch read now resolves with the stale backend epoch.
		releaseEpoch?.(null);
		const inflightResult = await inflight;
		await flush();

		// The bump must survive: the in-flight query reloads rather than serving
		// the pre-invalidation value.
		expect(inflightResult).not.toEqual(primed);
		expect(load).toHaveBeenCalledTimes(2);
	});

	it("captures epochs before load even when the value read fails", async () => {
		// When the value read errors, the epochs must still be captured *before*
		// load() runs. Re-reading them afterwards would pick up a write that
		// landed mid-load and stamp the stale value under the new epoch, so a
		// later read would serve it as a HIT.
		const store = new Map<string, string>();
		let failValueGet = true;
		let releaseLoad: (() => void) | undefined;
		const backend: ObjectCacheBackend = {
			get: (key) => {
				if (key.includes(":epoch:")) return Promise.resolve(store.get(key) ?? null);
				if (failValueGet) return Promise.reject(new Error("value get down"));
				return Promise.resolve(store.get(key) ?? null);
			},
			set: (key, value) => {
				store.set(key, value);
				return Promise.resolve();
			},
			delete: (key) => {
				store.delete(key);
				return Promise.resolve();
			},
		};
		__setObjectCacheBackendForTests(backend, { revalidate: 0, defaultTtl: 3600 });

		let n = 0;
		let parkFirst = true;
		const load = vi.fn(() => {
			const v = ++n;
			if (parkFirst) {
				parkFirst = false;
				return new Promise<{ n: number }>((resolve) => {
					releaseLoad = () => resolve({ n: v });
				});
			}
			return Promise.resolve({ n: v });
		});

		// Value read rejects → load path. Hold load open.
		const q1 = cachedQuery<{ n: number }>({ namespace: "posts", key: "k", load });
		await flush();

		// A write invalidates the namespace while load is in flight.
		invalidateObjectCache("posts");
		await flush();

		releaseLoad?.();
		const first = await q1;
		await flush();

		// Value reads work again; the value cached during the load must have been
		// stamped with the pre-load epoch, so the bump orphans it and we reload.
		failValueGet = false;
		const second = await cachedQuery<{ n: number }>({ namespace: "posts", key: "k", load });
		expect(second).not.toEqual(first);
		expect(load).toHaveBeenCalledTimes(2);
	});

	it("treats a backend read error as a miss without throwing", async () => {
		const backend = spyBackend();
		backend.get = vi.fn(() => Promise.reject(new Error("kv down")));
		__setObjectCacheBackendForTests(backend, { revalidate: 1000, defaultTtl: 3600 });
		const load = vi.fn(() => Promise.resolve({ n: 1 }));
		const result = await cachedQuery({ namespace: "t", key: "k", load });
		expect(result).toEqual({ n: 1 });
		expect(load).toHaveBeenCalledTimes(1);
	});

	it("does not hang when a backend read never settles — times out to a miss", async () => {
		// A backend.get that never resolves or rejects (the production hang:
		// a stalled KV read). With a short timeout the query must still settle.
		const backend = spyBackend();
		backend.get = vi.fn(() => new Promise<string | null>(() => {})); // never settles
		__setObjectCacheBackendForTests(backend, { revalidate: 1000, defaultTtl: 3600, timeout: 20 });
		const load = vi.fn(() => Promise.resolve({ n: 1 }));

		const result = await cachedQuery({ namespace: "t", key: "k", load });
		expect(result).toEqual({ n: 1 });
		expect(load).toHaveBeenCalledTimes(1);
	});

	it("reclaims an epoch read whose owner was cancelled and never settles", async () => {
		// On workerd a cancelled request's continuations never run — including
		// the epoch read's own timeout timer — so the shared in-flight promise
		// neither settles nor gets replaced. Simulated here with a get that
		// never settles and a timeout too long to fire during the test; the
		// deadline check is driven by Date.now, not timers.
		const store = new Map<string, string>();
		let stallEpoch = true;
		const backend: ObjectCacheBackend = {
			get: (key) => {
				if (stallEpoch && key.includes(":epoch:")) return new Promise<string | null>(() => {});
				return Promise.resolve(store.get(key) ?? null);
			},
			set: (key, value) => {
				store.set(key, value);
				return Promise.resolve();
			},
			delete: (key) => {
				store.delete(key);
				return Promise.resolve();
			},
		};
		__setObjectCacheBackendForTests(backend, { revalidate: 0, defaultTtl: 3600, timeout: 5000 });

		const load = vi.fn(() => Promise.resolve({ n: 1 }));

		// The cancelled owner: parks on the epoch read and is never awaited.
		void cachedQuery({ namespace: "posts", key: "k", load }).catch(() => {});
		await flush();

		// Past the read deadline (timeout + grace) the owner is presumed dead:
		// the next caller must start a fresh read instead of joining the dead
		// promise — which, on a recovered backend, settles normally.
		const realNow = Date.now();
		vi.spyOn(Date, "now").mockReturnValue(realNow + 6001);
		stallEpoch = false;

		await expect(cachedQuery({ namespace: "posts", key: "k", load })).resolves.toEqual({
			n: 1,
		});
		expect(load).toHaveBeenCalledTimes(1);
		vi.restoreAllMocks();
	});

	it("bounds a waiter on a foreign in-flight epoch read with its own timer", async () => {
		// A waiter must never await another request's epoch-read promise bare:
		// if the owner was cancelled the promise never settles. The waiter's
		// race timer belongs to the waiter's own (live) request, so the query
		// degrades to the last-known epoch instead of hanging.
		const store = new Map<string, string>();
		const backend: ObjectCacheBackend = {
			get: (key) => {
				if (key.includes(":epoch:")) return new Promise<string | null>(() => {}); // never settles
				return Promise.resolve(store.get(key) ?? null);
			},
			set: (key, value) => {
				store.set(key, value);
				return Promise.resolve();
			},
			delete: (key) => {
				store.delete(key);
				return Promise.resolve();
			},
		};
		__setObjectCacheBackendForTests(backend, {
			revalidate: 0,
			defaultTtl: 3600,
			timeout: 20_000,
		});

		const load = vi.fn(() => Promise.resolve({ n: 1 }));

		// The cancelled owner parks on the epoch read.
		void cachedQuery({ namespace: "posts", key: "k", load }).catch(() => {});
		await flush();

		// A waiter arriving late in the share window: its remaining bound is
		// short, so its own timer fires and the query settles. (Unfixed, the
		// waiter awaits the dead promise and hangs past the test timeout.)
		const realNow = Date.now();
		vi.spyOn(Date, "now").mockReturnValue(realNow + 20_900);
		await expect(cachedQuery({ namespace: "posts", key: "k", load })).resolves.toEqual({
			n: 1,
		});
		vi.restoreAllMocks();
	});

	it("self-heals after a stalled read instead of poisoning the namespace", async () => {
		// First the backend stalls (epoch + value reads hang); after the timeout
		// the namespace must recover and serve from cache on a healthy backend.
		const store = new Map<string, string>();
		let healthy = false;
		const backend: ObjectCacheBackend = {
			get: (key) =>
				healthy ? Promise.resolve(store.get(key) ?? null) : new Promise<string | null>(() => {}), // stalls while unhealthy
			set: (key, value) => {
				store.set(key, value);
				return Promise.resolve();
			},
			delete: (key) => {
				store.delete(key);
				return Promise.resolve();
			},
		};
		__setObjectCacheBackendForTests(backend, { revalidate: 0, defaultTtl: 3600, timeout: 20 });

		const load = vi.fn(() => Promise.resolve({ n: 1 }));

		// While stalled: degrades to load() instead of hanging.
		await expect(cachedQuery({ namespace: "posts", key: "k", load })).resolves.toEqual({ n: 1 });

		// Backend recovers; the stuck epoch promise must have settled (timed out)
		// and been replaced, so the namespace is usable again.
		healthy = true;
		await flush();
		await cachedQuery({ namespace: "posts", key: "k", load });
		await flush();
		const calls = load.mock.calls.length;
		await cachedQuery({ namespace: "posts", key: "k", load });
		// The second post-recovery call is served from cache (load not re-run).
		expect(load.mock.calls.length).toBe(calls);
	});

	it("falls back to the last known epoch when a shared read rejects", async () => {
		const backend = spyBackend();
		__setObjectCacheBackendForTests(backend, { revalidate: 1000 });
		backend.store.set("em:posts:k", encode({ e: [7], v: { n: 7 } }));
		const now = Date.now();
		const epochCache = globalState[Symbol.for("emdash:object-cache:epochs")] as Map<
			string,
			{ value: number; at: number; promise: Promise<number>; promiseAt: number }
		>;
		epochCache.set("posts", {
			value: 7,
			at: 0,
			promise: Promise.reject(new Error("request ended")),
			promiseAt: now,
		});

		const load = vi.fn(() => Promise.resolve({ n: 1 }));
		await expect(cachedQuery({ namespace: "posts", key: "k", load })).resolves.toEqual({ n: 7 });
		expect(load).not.toHaveBeenCalled();
	});

	it("falls back when a shared backend initialization was rejected by its owner", async () => {
		__setObjectCacheBackendForTests(null, { timeout: 20 });
		__setObjectCacheBackendInitForTests(Promise.reject(new Error("request ended")), Date.now());

		const load = vi.fn(() => Promise.resolve({ n: 1 }));
		await expect(cachedQuery({ namespace: "t", key: "k", load })).resolves.toEqual({ n: 1 });
		expect(load).toHaveBeenCalledTimes(1);
	});

	it("reclaims a dead backend initialization after its deadline", async () => {
		__setObjectCacheBackendForTests(null, { timeout: 20 });
		vi.spyOn(Date, "now").mockReturnValue(10_000);
		__setObjectCacheBackendInitForTests(neverSettles(), 8_979);
		const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

		try {
			const load = vi.fn(() => Promise.resolve({ n: 1 }));
			await expect(
				withTestDeadline(cachedQuery({ namespace: "t", key: "k", load })),
			).resolves.toEqual({ n: 1 });
			expect(load).toHaveBeenCalledTimes(1);
		} finally {
			warnSpy.mockRestore();
			vi.restoreAllMocks();
		}
	});

	it("bounds a waiter on another request's backend initialization", async () => {
		__setObjectCacheBackendForTests(null, { timeout: 20 });
		vi.spyOn(Date, "now").mockReturnValue(10_000);
		__setObjectCacheBackendInitForTests(neverSettles(), 8_990);

		try {
			const load = vi.fn(() => Promise.resolve({ n: 1 }));
			await expect(
				withTestDeadline(cachedQuery({ namespace: "t", key: "k", load })),
			).resolves.toEqual({ n: 1 });
			expect(load).toHaveBeenCalledTimes(1);
		} finally {
			vi.restoreAllMocks();
		}
	});
});

describe("coalesceObjectCacheWrites", () => {
	afterEach(() => {
		vi.restoreAllMocks();
		__setObjectCacheBackendForTests(null);
	});

	it("persists an explicitly waited invalidation before a coalescing scope ends", async () => {
		const backend = spyBackend();
		__setObjectCacheBackendForTests(backend, { revalidate: 1000, defaultTtl: 3600 });

		await withTestDeadline(
			coalesceObjectCacheWrites(async () => {
				invalidateObjectCache("posts");
				await invalidateObjectCache("posts", { waitForPersist: true });
				expect(backend.store.has("em:epoch:posts")).toBe(true);
			}),
		);
		await flush();
		expect(
			vi.mocked(backend.set).mock.calls.filter(([key]) => key === "em:epoch:posts"),
		).toHaveLength(1);
	});

	it("waits for an invalidation when the object cache is disabled", async () => {
		__setObjectCacheBackendForTests(null);

		await expect(
			withTestDeadline(invalidateObjectCache("posts", { waitForPersist: true })),
		).resolves.toBeUndefined();
	});

	it("shares same-tick waited writes while preserving the latest cache epoch", async () => {
		const backend = spyBackend();
		__setObjectCacheBackendForTests(backend, { revalidate: 0, defaultTtl: 3600 });
		let value = "before";
		const load = vi.fn(() => Promise.resolve(value));

		await cachedQuery({ namespace: "posts", key: "k", load });
		await flush();
		const first = invalidateObjectCache("posts", { waitForPersist: true });
		const second = invalidateObjectCache("posts", { waitForPersist: true });
		await Promise.all([first, second]);

		value = "after";
		const epochs: (readonly number[])[] = [];
		expect(
			await cachedQueryWithEpochs({
				namespace: "posts",
				key: "k",
				load,
				onEpochs: (read) => epochs.push(read),
			}),
		).toBe("after");

		const epochWrites = vi
			.mocked(backend.set)
			.mock.calls.filter(([key]) => key === "em:epoch:posts");
		expect(epochWrites).toHaveLength(1);
		expect(epochWrites[0]?.[1]).toBe(String(epochs.at(-1)?.[0]));
		await flush();

		// A fresh isolate must use the persisted epoch and hit the snapshot written
		// under it, rather than invoking the loader again.
		__setObjectCacheBackendForTests(backend, { revalidate: 0, defaultTtl: 3600 });
		const readerLoad = vi.fn(() => Promise.resolve("reader load"));
		expect(await cachedQuery({ namespace: "posts", key: "k", load: readerLoad })).toBe("after");
		expect(readerLoad).not.toHaveBeenCalled();
	});

	it("does not wait for marker persistence when waiting for an epoch", async () => {
		const backend = spyBackend();
		__setObjectCacheBackendForTests(backend);
		let releaseMarker!: () => void;
		const gate = new Promise<void>((resolve) => (releaseMarker = resolve));
		let markerStarted!: () => void;
		const markerReady = new Promise<void>((resolve) => (markerStarted = resolve));
		const set = backend.set;
		backend.set = vi.fn(async (key: string, value: string) => {
			if (key === "em:epochs-changed") {
				markerStarted();
				await gate;
			}
			await set(key, value);
		});

		try {
			const waited = invalidateObjectCache("widgets", { waitForPersist: true });
			await withTestDeadline(markerReady);
			await withTestDeadline(waited);
		} finally {
			releaseMarker();
			await flush();
		}
	});

	it("does not block a waited epoch on another namespace's write", async () => {
		const backend = spyBackend();
		__setObjectCacheBackendForTests(backend);
		let releaseMenus!: () => void;
		const gate = new Promise<void>((resolve) => (releaseMenus = resolve));
		const set = backend.set;
		backend.set = vi.fn(async (key: string, value: string) => {
			if (key === "em:epoch:menus") await gate;
			await set(key, value);
		});

		try {
			invalidateObjectCache("menus");
			await flush();
			await withTestDeadline(invalidateObjectCache("widgets", { waitForPersist: true }));
			expect(backend.store.has("em:epoch:widgets")).toBe(true);
			expect(backend.store.has("em:epochs-changed")).toBe(false);
		} finally {
			releaseMenus();
			await flush();
		}
		expect(backend.store.has("em:epochs-changed")).toBe(true);
	});

	it("settles a stalled waited epoch write after the configured timeout", async () => {
		const backend = spyBackend();
		backend.set = vi.fn((key: string) => {
			if (key === "em:epoch:comments") return new Promise<void>(() => {});
			return Promise.resolve();
		});
		__setObjectCacheBackendForTests(backend, { timeout: 20 });
		const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

		await expect(
			withTestDeadline(invalidateObjectCache("comments", { waitForPersist: true })),
		).resolves.toBeUndefined();
		expect(errorSpy).toHaveBeenCalledWith(
			"[object-cache] epoch bump failed for",
			"comments",
			expect.any(Error),
		);
	});

	it("writes the latest held epoch once when the work throws", async () => {
		const backend = spyBackend();
		__setObjectCacheBackendForTests(backend, { revalidate: 1000, defaultTtl: 3600 });
		const now = vi.spyOn(Date, "now");

		await expect(
			coalesceObjectCacheWrites(async () => {
				now.mockReturnValue(1_000);
				invalidateObjectCache("posts");
				await flush();
				now.mockReturnValue(2_000);
				invalidateObjectCache("posts");
				throw new Error("seed failed");
			}),
		).rejects.toThrow("seed failed");
		await flush();

		const epochWrites = vi
			.mocked(backend.set)
			.mock.calls.filter(([key]) => key === "em:epoch:posts");
		expect(epochWrites).toEqual([["em:epoch:posts", "2000"]]);
	});

	it("writes through invalidations made after the work has ended", async () => {
		const backend = spyBackend();
		__setObjectCacheBackendForTests(backend, { revalidate: 1000, defaultTtl: 3600 });
		let release!: () => void;
		let late!: Promise<void>;

		await coalesceObjectCacheWrites(async () => {
			const released = new Promise<void>((resolve) => {
				release = resolve;
			});
			late = released.then(() => invalidateObjectCache("menus"));
		});
		release();
		await late;
		await flush();

		expect(backend.store.has("em:epoch:menus")).toBe(true);
	});
});

describe("deferObjectCacheInvalidations", () => {
	afterEach(() => {
		vi.restoreAllMocks();
		__setObjectCacheBackendForTests(null);
	});

	it("holds an invalidation until the scope ends", async () => {
		const backend = spyBackend();
		__setObjectCacheBackendForTests(backend, { revalidate: 1000, defaultTtl: 3600 });

		await deferObjectCacheInvalidations(async () => {
			invalidateObjectCache("posts");
			await flush();
			expect(backend.store.has("em:epoch:posts")).toBe(false);
		});
		await flush();

		expect(backend.store.has("em:epoch:posts")).toBe(true);
	});

	it("keeps an explicitly waited invalidation behind the transaction barrier", async () => {
		const backend = spyBackend();
		__setObjectCacheBackendForTests(backend, { revalidate: 1000, defaultTtl: 3600 });
		let value = "before commit";
		const load = () => Promise.resolve(value);
		await cachedQuery({ namespace: "widgets", key: "area", load });
		await flush();

		await withTestDeadline(
			deferObjectCacheInvalidations(async () => {
				await invalidateObjectCache("widgets", { waitForPersist: true });
				expect(await cachedQuery({ namespace: "widgets", key: "area", load })).toBe(
					"before commit",
				);
				await flush();
				expect(backend.store.has("em:epoch:widgets")).toBe(false);
				value = "after commit";
			}),
		);
		await invalidateObjectCache("widgets", { waitForPersist: true });
		expect(backend.store.has("em:epoch:widgets")).toBe(true);
		expect(await cachedQuery({ namespace: "widgets", key: "area", load })).toBe("after commit");
		await flush();
	});

	it("joins a nested scope to the outermost one", async () => {
		const backend = spyBackend();
		__setObjectCacheBackendForTests(backend, { revalidate: 1000, defaultTtl: 3600 });

		await deferObjectCacheInvalidations(async () => {
			await deferObjectCacheInvalidations(() => {
				invalidateObjectCache("posts");
				return Promise.resolve();
			});
			await flush();
			// The inner scope ending must not release the outer scope's hold.
			expect(backend.store.has("em:epoch:posts")).toBe(false);
		});
		await flush();

		expect(backend.store.has("em:epoch:posts")).toBe(true);
	});

	it("applies held invalidations when the work throws", async () => {
		const backend = spyBackend();
		__setObjectCacheBackendForTests(backend, { revalidate: 1000, defaultTtl: 3600 });

		await expect(
			deferObjectCacheInvalidations(async () => {
				invalidateObjectCache("posts");
				await flush();
				throw new Error("rolled back");
			}),
		).rejects.toThrow("rolled back");
		await flush();

		// Values cached from reads made through the transaction must not outlive
		// its rollback, so the bump has to land either way.
		expect(backend.store.has("em:epoch:posts")).toBe(true);
	});

	it("writes through invalidations made after the scope has ended", async () => {
		const backend = spyBackend();
		__setObjectCacheBackendForTests(backend, { revalidate: 1000, defaultTtl: 3600 });
		let release!: () => void;
		let late!: Promise<void>;

		await deferObjectCacheInvalidations(async () => {
			const released = new Promise<void>((resolve) => {
				release = resolve;
			});
			late = released.then(() => invalidateObjectCache("taxonomies"));
			await Promise.resolve();
		});
		release();
		await late;
		await flush();

		expect(backend.store.has("em:epoch:taxonomies")).toBe(true);
	});
});

describe("last content write stamp", () => {
	beforeEach(() => {
		__setObjectCacheBackendForTests(spyBackend(), { revalidate: 1000, defaultTtl: 3600 });
	});
	afterEach(() => {
		__setObjectCacheBackendForTests(null);
	});

	it("falls back when a shared last-content-write read was rejected by its owner", async () => {
		const state = globalState[Symbol.for("emdash:object-cache:last-content-write")] as {
			value: number;
			at: number;
			promise?: Promise<number>;
			promiseAt?: number;
		};
		state.value = 11;
		state.at = 0;
		state.promise = Promise.reject(new Error("request ended"));
		state.promiseAt = Date.now();

		await expect(getLastContentWriteAt()).resolves.toBe(11);
	});

	it("stamps lastContentWriteAt when invalidating a content: namespace", async () => {
		expect(await getLastContentWriteAt()).toBe(0);
		const before = Date.now();
		invalidateObjectCache("content:posts");
		const local = await getLastContentWriteAt();
		expect(local).toBeGreaterThanOrEqual(before);
		await flush();
	});

	it("stamps via invalidateCollectionCache", async () => {
		invalidateCollectionCache("posts");
		expect(await getLastContentWriteAt()).toBeGreaterThan(0);
	});

	it("does not stamp on non-content namespaces", async () => {
		invalidateObjectCache("settings");
		invalidateObjectCache("menus");
		invalidateObjectCache("bylines");
		invalidateObjectCache("taxonomies");
		invalidateObjectCache("schema");
		invalidateObjectCache("comments");
		expect(await getLastContentWriteAt()).toBe(0);
	});

	it("persists the stamp to the backend under a stable key", async () => {
		const backend = spyBackend();
		__setObjectCacheBackendForTests(backend, { revalidate: 1000, defaultTtl: 3600 });
		invalidateObjectCache("content:posts");
		const local = await getLastContentWriteAt();
		await flush();
		const setKeys = vi.mocked(backend.set).mock.calls.map((c) => c[0]);
		expect(setKeys).toContain("em:last-content-write-at");
		expect(backend.store.get("em:last-content-write-at")).toBe(String(local));
	});

	it("caches a confirmed zero marker within the revalidate window", async () => {
		const backend = spyBackend();
		__setObjectCacheBackendForTests(backend, { revalidate: 60_000, defaultTtl: 3600 });
		expect(await getLastContentWriteAt()).toBe(0);
		expect(backend.get).toHaveBeenCalledTimes(1);
		expect(await getLastContentWriteAt()).toBe(0);
		expect(backend.get).toHaveBeenCalledTimes(1);
	});

	it("merges a fresher backend stamp on cold isolate read", async () => {
		const backend = spyBackend();
		backend.store.set("em:last-content-write-at", "1700000000000");
		__setObjectCacheBackendForTests(backend, { revalidate: 0, defaultTtl: 3600 });
		const got = await getLastContentWriteAt();
		expect(got).toBe(1_700_000_000_000);
	});

	it("does not let a stale backend read lower a fresher local stamp", async () => {
		const backend = spyBackend();
		backend.store.set("em:last-content-write-at", "100");
		__setObjectCacheBackendForTests(backend, { revalidate: 0, defaultTtl: 3600 });
		invalidateObjectCache("content:posts");
		const local = await getLastContentWriteAt();
		expect(local).toBeGreaterThan(100);
	});
});

describe("change marker", () => {
	const MARKER = "em:epochs-changed";
	const SETTLE_MS = 120_000;
	const MAX_TRUST_MS = 600_000;
	let clock: number;
	let backend: ReturnType<typeof spyBackend>;

	beforeEach(() => {
		clock = 1_800_000_000_000;
		vi.spyOn(Date, "now").mockImplementation(() => clock);
		backend = spyBackend();
		__setObjectCacheBackendForTests(backend, { revalidate: 1000, defaultTtl: 3600, timeout: 2000 });
	});
	afterEach(() => {
		vi.restoreAllMocks();
		__setObjectCacheBackendForTests(null);
	});

	/** Another isolate's write: bump the epoch, then rewrite the marker. */
	function remoteWrite(namespace: string, { marker = true, writerClock = clock } = {}): void {
		backend.store.set(`em:epoch:${namespace}`, String(clock));
		if (marker) backend.store.set(MARKER, `${writerClock}.remote-${clock}`);
	}

	function epochReads(): string[] {
		return vi
			.mocked(backend.get)
			.mock.calls.map(([key]) => key)
			.filter((key) => key.includes(":epoch:") || key === MARKER);
	}

	it("falls back when a shared change-marker read was rejected by its owner", async () => {
		const now = clock;
		const epochCache = globalState[Symbol.for("emdash:object-cache:epochs")] as Map<
			string,
			{ value: number; at: number; readAt: number; token: string }
		>;
		epochCache.set("content:v2:listings", {
			value: 4,
			at: now - 2_000,
			readAt: now,
			token: "owner-token",
		});
		const markerState = globalState[Symbol.for("emdash:object-cache:change-marker")] as {
			marker: { token: string; writtenAt: number } | null;
			at: number;
			failed: boolean;
			promise?: Promise<unknown>;
			promiseAt?: number;
		};
		markerState.marker = { token: "owner-token", writtenAt: now - SETTLE_MS };
		markerState.promise = Promise.reject(new Error("request ended"));
		markerState.promiseAt = now;

		const load = vi.fn(() => Promise.resolve({ n: 1 }));
		await expect(
			cachedQuery({ namespace: contentNamespaces("listings"), key: "entry", load }),
		).resolves.toEqual({ n: 1 });
		expect(load).toHaveBeenCalledTimes(1);
	});

	async function render(load: () => Promise<unknown>): Promise<void> {
		await cachedQuery({
			namespace: contentNamespaces("listings"),
			key: "entry:listing-1",
			load,
		});
		await Promise.all(
			["main", "footer", "topbar"].map((menu) =>
				cachedQuery({ namespace: CacheNamespace.MENUS, key: `menu:${menu}`, load }),
			),
		);
		await cachedQuery({ namespace: contentNamespaces("events"), key: "list", load });
		await cachedQuery({ namespace: contentNamespaces("banners"), key: "list", load });
		await flush();
	}

	it("revalidates every cached epoch of a render with one read", async () => {
		const load = vi.fn(() => Promise.resolve({ n: 1 }));
		invalidateObjectCache("settings");
		await flush();

		clock += SETTLE_MS;
		await render(load);
		vi.mocked(backend.get).mockClear();

		clock += 60_000;
		await render(load);

		expect(epochReads()).toEqual([MARKER]);
		expect(load).toHaveBeenCalledTimes(6);
	});

	it("writes the marker after the epoch writes it covers", async () => {
		invalidateCollectionCache("posts");
		invalidateObjectCache("bylines");
		await flush();

		const keys = vi.mocked(backend.set).mock.calls.map(([key]) => key);
		const markerAt = keys.indexOf(MARKER);
		expect(keys.filter((key) => key === MARKER)).toHaveLength(1);
		for (const ns of ["content:v2:posts", "content:posts", "bylines"]) {
			expect(keys.indexOf(`em:epoch:${ns}`)).toBeLessThan(markerAt);
		}
	});

	it("rewrites the marker while an earlier epoch write is still in flight", async () => {
		let release!: () => void;
		const set = backend.set;
		backend.set = vi.fn((key: string, value: string) =>
			key === "em:epoch:menus"
				? new Promise<void>((resolve) => {
						release = () => resolve(set(key, value));
					})
				: set(key, value),
		);
		invalidateObjectCache("menus");
		await flush();

		clock += 2_000;
		invalidateObjectCache("bylines");
		await flush();
		expect(backend.store.has(MARKER)).toBe(true);
		release();
		await flush();
	});

	it("reloads after another isolate publishes", async () => {
		const load = vi.fn(() => Promise.resolve({ n: Math.random() }));
		remoteWrite("posts");
		clock += SETTLE_MS;
		const before = await cachedQuery({ namespace: "posts", key: "k", load });
		await flush();
		clock += 60_000;
		await cachedQuery({ namespace: "posts", key: "k", load });
		expect(load).toHaveBeenCalledTimes(1);

		remoteWrite("posts");
		clock += 1_001;
		const after = await cachedQuery({ namespace: "posts", key: "k", load });

		expect(load).toHaveBeenCalledTimes(2);
		expect(after).not.toEqual(before);
	});

	it("reloads after a publish from an isolate whose clock runs behind", async () => {
		const load = vi.fn(() => Promise.resolve({ n: Math.random() }));
		remoteWrite("posts");
		clock += SETTLE_MS;
		await cachedQuery({ namespace: "posts", key: "k", load });
		await flush();

		remoteWrite("posts", { writerClock: clock - 2 * SETTLE_MS });
		clock += 1_001;
		await cachedQuery({ namespace: "posts", key: "k", load });

		expect(load).toHaveBeenCalledTimes(2);
	});

	it("re-reads an epoch that was read before the marker settled", async () => {
		// The marker is new but this location's KV still serves the old epoch.
		const load = vi.fn(() => Promise.resolve({ n: Math.random() }));
		remoteWrite("posts");
		backend.store.set("em:epoch:posts", "1");
		await cachedQuery({ namespace: "posts", key: "k", load });
		await flush();

		clock += 30_000;
		backend.store.set("em:epoch:posts", String(clock));
		await cachedQuery({ namespace: "posts", key: "k", load });

		expect(load).toHaveBeenCalledTimes(2);
	});

	it("does not trust epochs while no marker has been written", async () => {
		// An isolate on an older release bumps epochs without writing a marker.
		const load = vi.fn(() => Promise.resolve({ n: Math.random() }));
		await cachedQuery({ namespace: "posts", key: "k", load });
		await flush();

		clock += SETTLE_MS;
		remoteWrite("posts", { marker: false });
		await cachedQuery({ namespace: "posts", key: "k", load });

		expect(load).toHaveBeenCalledTimes(2);
	});

	it("re-reads an epoch bumped without a marker change once the trust window ends", async () => {
		const load = vi.fn(() => Promise.resolve({ n: Math.random() }));
		remoteWrite("posts");
		clock += SETTLE_MS;
		await cachedQuery({ namespace: "posts", key: "k", load });
		await flush();

		remoteWrite("posts", { marker: false });
		clock += MAX_TRUST_MS - 1;
		await cachedQuery({ namespace: "posts", key: "k", load });
		expect(load).toHaveBeenCalledTimes(1);

		clock += 1_000;
		await cachedQuery({ namespace: "posts", key: "k", load });
		expect(load).toHaveBeenCalledTimes(2);
	});

	it("reads every epoch on every query with revalidate: 0", async () => {
		__setObjectCacheBackendForTests(backend, { revalidate: 0, defaultTtl: 3600 });
		const load = vi.fn(() => Promise.resolve({ n: Math.random() }));
		remoteWrite("posts");
		clock += SETTLE_MS;
		await cachedQuery({ namespace: "posts", key: "k", load });
		await flush();
		vi.mocked(backend.get).mockClear();

		clock += 60_000;
		await cachedQuery({ namespace: "posts", key: "k", load });

		expect(epochReads()).toContain("em:epoch:posts");
	});

	it("does not read the marker with revalidate: 0", async () => {
		__setObjectCacheBackendForTests(backend, { revalidate: 0, defaultTtl: 3600 });
		const load = vi.fn(() => Promise.resolve({ n: 1 }));
		await cachedQuery({ namespace: "posts", key: "k", load });
		await flush();

		expect(epochReads()).not.toContain(MARKER);
	});

	it("rewrites the marker after an epoch write that fails", async () => {
		// The backend may give up on a write that still lands.
		const set = backend.set;
		backend.set = vi.fn((key: string, value: string) =>
			key === "em:epoch:menus" ? Promise.reject(new Error("kv timed out")) : set(key, value),
		);
		vi.spyOn(console, "error").mockImplementation(() => {});
		invalidateObjectCache("menus");
		await flush();

		expect(backend.store.has(MARKER)).toBe(true);
	});

	it("does not wait for the marker on a re-check within two minutes of a change", async () => {
		const load = vi.fn(() => Promise.resolve({ n: Math.random() }));
		remoteWrite("posts");
		clock += SETTLE_MS;
		await cachedQuery({ namespace: "posts", key: "k", load });
		await flush();

		remoteWrite("posts");
		clock += 1_001;
		await cachedQuery({ namespace: "posts", key: "k", load });
		await flush();
		expect(load).toHaveBeenCalledTimes(2);
		vi.mocked(backend.get).mockClear();

		clock += 1_001;
		await cachedQuery({ namespace: "posts", key: "k", load });

		expect(epochReads()).toEqual(["em:epoch:posts"]);
		expect(load).toHaveBeenCalledTimes(2);
	});

	it("does not rewrite the marker for a change that only touches comments", async () => {
		invalidateCommentObjectCache();
		await flush();

		expect(backend.store.has("em:epoch:comments")).toBe(true);
		expect(backend.store.has(MARKER)).toBe(false);
	});

	it("always reads the comments epoch directly", async () => {
		const load = vi.fn(() => Promise.resolve({ n: Math.random() }));
		remoteWrite("posts");
		clock += SETTLE_MS;
		await cachedQuery({ namespace: "posts", key: "k", load });
		await cachedQuery({ namespace: CacheNamespace.COMMENTS, key: "k", load });
		await flush();
		vi.mocked(backend.get).mockClear();

		clock += 60_000;
		await cachedQuery({ namespace: CacheNamespace.COMMENTS, key: "k", load });

		expect(epochReads()).toEqual(["em:epoch:comments"]);
	});

	it("does not hold the marker back for a comments write in flight", async () => {
		let release!: () => void;
		const set = backend.set;
		backend.set = vi.fn((key: string, value: string) =>
			key === "em:epoch:comments"
				? new Promise<void>((resolve) => {
						release = () => resolve(set(key, value));
					})
				: set(key, value),
		);
		invalidateCommentObjectCache();
		invalidateObjectCache("bylines");
		await flush();

		expect(backend.store.has(MARKER)).toBe(true);
		release();
		await flush();
	});

	it("retries a failed marker read after revalidate", async () => {
		const load = vi.fn(() => Promise.resolve({ n: 1 }));
		remoteWrite("posts");
		const get = backend.get;
		backend.get = vi.fn((key: string) =>
			key === MARKER ? Promise.reject(new Error("kv timed out")) : get(key),
		);
		clock += SETTLE_MS;
		await cachedQuery({ namespace: "posts", key: "k", load });
		await flush();

		backend.get = vi.fn(get);
		clock += 1_001;
		await cachedQuery({ namespace: "posts", key: "k", load });
		await flush();
		clock += SETTLE_MS;
		await cachedQuery({ namespace: "posts", key: "k", load });
		await flush();
		vi.mocked(backend.get).mockClear();

		clock += 60_000;
		await cachedQuery({ namespace: "posts", key: "k", load });

		expect(epochReads()).toEqual([MARKER]);
	});

	it("starts a new marker read once a stalled one passes the deadline", async () => {
		__setObjectCacheBackendForTests(backend, { revalidate: 1000, defaultTtl: 3600, timeout: 0 });
		const load = vi.fn(() => Promise.resolve({ n: 1 }));
		remoteWrite("posts");
		const get = backend.get;
		backend.get = vi.fn((key: string) =>
			key === MARKER ? neverSettles<string | null>() : get(key),
		);
		clock += SETTLE_MS;
		await cachedQuery({ namespace: "posts", key: "k", load });
		await flush();

		backend.get = vi.fn(get);
		clock += 3_001; // past epochReadDeadline() with timeout: 0
		await cachedQuery({ namespace: "posts", key: "k", load });
		await flush();
		clock += 1_001;
		await cachedQuery({ namespace: "posts", key: "k", load });
		await flush();
		vi.mocked(backend.get).mockClear();

		clock += 60_000;
		await cachedQuery({ namespace: "posts", key: "k", load });

		expect(epochReads()).toEqual([MARKER]);
	});

	it("re-reads epochs when the marker read fails", async () => {
		const load = vi.fn(() => Promise.resolve({ n: Math.random() }));
		remoteWrite("posts");
		clock += SETTLE_MS;
		await cachedQuery({ namespace: "posts", key: "k", load });
		await flush();

		const get = backend.get;
		backend.get = vi.fn((key: string) =>
			key === MARKER ? Promise.reject(new Error("kv down")) : get(key),
		);
		remoteWrite("posts", { marker: false });
		clock += 1_001;
		await cachedQuery({ namespace: "posts", key: "k", load });

		expect(load).toHaveBeenCalledTimes(2);
	});
});
