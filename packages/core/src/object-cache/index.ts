/**
 * Object cache — distributed read-through query cache.
 *
 * Layering (per query):
 *
 *   requestCached   → in-request dedupe (per render, WeakMap on ALS context)
 *   cachedQuery     → THIS layer: distributed L2 (KV / memory), epoch-keyed
 *   database        → source of truth
 *
 * Optional and off by default: when no `objectCache` descriptor is configured,
 * `virtual:emdash/object-cache` exports `createObjectCache = undefined`,
 * {@link getBackend} resolves to `null`, and {@link cachedQuery} is a
 * transparent passthrough to its `load` function. Configure with
 * `memoryCache()` (Node) or `kvCache()` from `@emdash-cms/cloudflare`.
 *
 * Invalidation is epoch-based: each cache key embeds a per-namespace epoch
 * ("last changed" marker) read from the backend. A write calls
 * {@link invalidateObjectCache}, which stamps the namespace epoch to
 * `Date.now()`; every previously-stored key for that namespace is instantly
 * orphaned and reclaimed by its TTL. This is O(1) and needs no key
 * enumeration (KV has no prefix delete).
 *
 * Every batch of epoch writes also rewrites one site-wide change marker. When
 * an isolate's cached epochs pass `revalidate`, it reads that marker; if the
 * marker is unchanged it keeps all of them, so a render re-reads one key
 * rather than one per namespace. See {@link getChangeMarker}. The `comments`
 * epoch is left out: any visitor can bump it, and it is always read directly.
 *
 * The singleton backend/config and the per-isolate epoch cache live on
 * `globalThis` behind `Symbol.for` keys so Vite SSR chunk duplication can't
 * fork them (same pattern as `request-context.ts`).
 */

import { AsyncLocalStorage } from "node:async_hooks";

import { after } from "../after.js";
import { getRequestContext } from "../request-context.js";
import { decode, encode } from "./codec.js";
import type {
	CreateObjectCacheBackendFn,
	ObjectCacheBackend,
	ObjectCacheRuntimeConfig,
} from "./types.js";

const DEFAULT_KEY_PREFIX = "em";
const DEFAULT_TTL_SECONDS = 3600;
const DEFAULT_REVALIDATE_MS = 1000;
const DEFAULT_TIMEOUT_MS = 2000;

interface BackendHolder {
	/** Whether the virtual module has been loaded and the backend resolved. */
	initialized: boolean;
	/** Resolved backend, or `null` when no object cache is configured. */
	backend: ObjectCacheBackend | null;
	/** In-flight initialization promise (dedupes concurrent first calls). */
	initPromise: Promise<ObjectCacheBackend | null> | null;
	/** `Date.now()` when the in-flight initialization started. */
	initPromiseAt?: number;
	config: Required<Pick<ObjectCacheRuntimeConfig, "keyPrefix">> & {
		defaultTtl: number;
		revalidate: number;
		timeout: number;
	};
}

/**
 * Race a backend operation against a timeout so a stalled call (e.g. a KV read
 * that never resolves *and* never rejects — a cold cross-region read, or one
 * queued behind the Workers simultaneous-connection limit) degrades to a
 * rejection instead of hanging the isolate. A rejection is benign: callers
 * already treat a failed read as a cache miss / last-known epoch.
 */
function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
	if (!(ms > 0)) return promise;
	let timer: ReturnType<typeof setTimeout>;
	const timeout = new Promise<never>((_resolve, reject) => {
		timer = setTimeout(() => {
			reject(new Error(`object-cache ${label} timed out after ${ms}ms`));
		}, ms);
	});
	return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

interface EpochEntry {
	value: number;
	/** `Date.now()` at which this epoch was read from the backend. */
	at: number;
	/** In-flight read, so concurrent callers share one backend round-trip. */
	promise?: Promise<number>;
	/**
	 * `Date.now()` at which the in-flight read started. Callers use it to
	 * decide whether the read's owner can still be alive (see
	 * {@link epochReadDeadline}) — past the deadline the promise is presumed
	 * dead and the next caller reclaims by starting a fresh read.
	 */
	promiseAt?: number;
	/** `Date.now()` when the backend read that produced `value` started. */
	readAt?: number;
	/** Change-marker token known when `value` was read; see {@link getChangeMarker}. */
	token?: string;
}

/**
 * Site-wide change marker: rewritten with a fresh token after every batch of
 * epoch writes, so an isolate can revalidate all of its cached epochs with one
 * backend read instead of one read per namespace.
 */
interface ChangeMarker {
	token: string;
	/** Writer's `Date.now()` when the marker was written, parsed from the token. */
	writtenAt: number;
}

interface ChangeMarkerState {
	/** Last marker read from the backend; `null` when absent or unreadable. */
	marker: ChangeMarker | null;
	/** `Date.now()` when `marker` was read; 0 if never read in this isolate. */
	at: number;
	/** Whether that read failed or timed out, rather than finding no marker. */
	failed: boolean;
	promise?: Promise<ChangeMarker | null>;
	promiseAt?: number;
}

/**
 * A marker only vouches for an epoch read at least this long after the marker
 * was written. KV serves edge-cached values for up to ~60s after a write, so an
 * epoch read sooner may predate the write that produced the marker; such an
 * epoch is re-read until a read lands past this window.
 */
const MARKER_SETTLE_MS = 120_000;

/**
 * Longest an epoch may be reused on the marker's word before it is re-read
 * from the backend. Bounds staleness when a marker write is lost, or when an
 * isolate running an older release bumps an epoch without rewriting the marker.
 */
const MARKER_MAX_TRUST_MS = 600_000;

/** Minimum gap between marker writes; KV rejects a second write to a key within a second. */
const MARKER_RETRY_MS = 1_100;

/**
 * Extra time past the configured read timeout before an in-flight epoch read
 * is presumed dead. A live owner's read settles within `timeout` (enforced by
 * {@link withTimeout}), so the grace only needs to absorb scheduling jitter.
 */
const EPOCH_READ_GRACE_MS = 1_000;

/**
 * How long an in-flight epoch read may be trusted. A read older than this can
 * only exist because its owning request was cancelled mid-await — on workerd
 * a cancelled request's continuations never run, *including the timeout's own
 * `setTimeout` callback*, so the shared promise never settles and is never
 * replaced. A cross-request promise may also reject immediately when the
 * runtime detects that its owner has ended; callers treat that the same as a
 * timeout. With the timeout disabled (`timeout: 0`) the default is used as
 * the deadline; the worst case of guessing too short is one duplicate
 * backend read.
 */
function epochReadDeadline(): number {
	const timeout = holder.config.timeout > 0 ? holder.config.timeout : DEFAULT_TIMEOUT_MS;
	return timeout + EPOCH_READ_GRACE_MS;
}

/**
 * Await another request's in-flight epoch read, bounded by the waiter's own
 * timer. The bare promise must never be awaited across requests: if the
 * owning request is cancelled, the promise may never settle or may reject
 * immediately (see {@link epochReadDeadline}) and an unguarded waiter hangs or
 * throws. The race timer below belongs to the *waiter's* request context and
 * therefore always fires; on timeout or rejection the waiter degrades to
 * `fallback` (the last known epoch), the same contract as a failed backend read.
 */
function raceInFlightEpochRead(
	promise: Promise<number>,
	ms: number,
	fallback: number,
): Promise<number> {
	let timer: ReturnType<typeof setTimeout>;
	const timeout = new Promise<number>((resolve) => {
		timer = setTimeout(resolve, Math.max(ms, 1), fallback);
	});
	return Promise.race([promise.catch(() => fallback), timeout]).finally(() => clearTimeout(timer));
}

/** Bound a waiter on another request's backend initialization. */
function raceInFlightBackendInit(
	promise: Promise<ObjectCacheBackend | null>,
	ms: number,
): Promise<ObjectCacheBackend | null> {
	let timer: ReturnType<typeof setTimeout>;
	const timeout = new Promise<ObjectCacheBackend | null>((resolve) => {
		timer = setTimeout(resolve, Math.max(ms, 1), null);
	});
	return Promise.race([promise.catch(() => null), timeout]).finally(() => clearTimeout(timer));
}

const BACKEND_KEY = Symbol.for("emdash:object-cache:backend");
const EPOCH_KEY = Symbol.for("emdash:object-cache:epochs");
const PENDING_KEY = Symbol.for("emdash:object-cache:pending-bumps:v2");
const LAST_CONTENT_WRITE_KEY = Symbol.for("emdash:object-cache:last-content-write");
const PENDING_CONTENT_WRITE_KEY = Symbol.for("emdash:object-cache:pending-content-write");
const WRITE_SCOPE_KEY = Symbol.for("emdash:object-cache:write-scope");
const INVALIDATION_SCOPE_KEY = Symbol.for("emdash:object-cache:invalidation-scope");
const CHANGE_MARKER_KEY = Symbol.for("emdash:object-cache:change-marker");
const MARKER_WRITE_KEY = Symbol.for("emdash:object-cache:marker-write");
const g = globalThis as Record<symbol, unknown>;

const holder: BackendHolder =
	// eslint-disable-next-line typescript/no-unsafe-type-assertion -- globalThis singleton pattern (see request-context.ts)
	(g[BACKEND_KEY] as BackendHolder | undefined) ??
	(() => {
		const h: BackendHolder = {
			initialized: false,
			backend: null,
			initPromise: null,
			config: {
				keyPrefix: DEFAULT_KEY_PREFIX,
				defaultTtl: DEFAULT_TTL_SECONDS,
				revalidate: DEFAULT_REVALIDATE_MS,
				timeout: DEFAULT_TIMEOUT_MS,
			},
		};
		g[BACKEND_KEY] = h;
		return h;
	})();

const epochCache: Map<string, EpochEntry> =
	// eslint-disable-next-line typescript/no-unsafe-type-assertion -- globalThis singleton pattern (see request-context.ts)
	(g[EPOCH_KEY] as Map<string, EpochEntry> | undefined) ??
	(() => {
		const m = new Map<string, EpochEntry>();
		g[EPOCH_KEY] = m;
		return m;
	})();

type PendingBumps = Map<string, Promise<void>>;

/** Namespaces with a backend epoch write already scheduled this tick. */
const pendingBumps: PendingBumps =
	// eslint-disable-next-line typescript/no-unsafe-type-assertion -- globalThis singleton pattern (see request-context.ts)
	(g[PENDING_KEY] as PendingBumps | undefined) ??
	(() => {
		const m: PendingBumps = new Map();
		g[PENDING_KEY] = m;
		return m;
	})();

/**
 * Isolate-local ms-epoch of the last content-namespace invalidation, plus a
 * cached backend read (same revalidate window as epochs). Adapters that need
 * to prefer fresh SQL after a publish (e.g. Hyperdrive `cachedBinding`) read
 * this via {@link getLastContentWriteAt}.
 */
interface LastContentWriteState {
	/** Local / merged stamp; 0 if never set in this isolate. */
	value: number;
	/** `Date.now()` when `value` was last confirmed from the backend (or local stamp). */
	at: number;
	promise?: Promise<number>;
	promiseAt?: number;
}

const lastContentWrite: LastContentWriteState =
	// eslint-disable-next-line typescript/no-unsafe-type-assertion -- globalThis singleton pattern (see request-context.ts)
	(g[LAST_CONTENT_WRITE_KEY] as LastContentWriteState | undefined) ??
	(() => {
		const s: LastContentWriteState = { value: 0, at: 0 };
		g[LAST_CONTENT_WRITE_KEY] = s;
		return s;
	})();

/** Whether a backend persist of the content-write stamp is already scheduled. */
const contentWritePersist: { pending: boolean } =
	// eslint-disable-next-line typescript/no-unsafe-type-assertion -- globalThis singleton pattern (see request-context.ts)
	(g[PENDING_CONTENT_WRITE_KEY] as { pending: boolean } | undefined) ??
	(() => {
		const s = { pending: false };
		g[PENDING_CONTENT_WRITE_KEY] = s;
		return s;
	})();

const changeMarker: ChangeMarkerState =
	// eslint-disable-next-line typescript/no-unsafe-type-assertion -- globalThis singleton pattern (see request-context.ts)
	(g[CHANGE_MARKER_KEY] as ChangeMarkerState | undefined) ??
	(() => {
		const s: ChangeMarkerState = { marker: null, at: 0, failed: false };
		g[CHANGE_MARKER_KEY] = s;
		return s;
	})();

interface MarkerWriteState {
	/** Epoch writes scheduled but not yet settled. */
	epochWritesInFlight: number;
	/** `Date.now()` when the in-flight count last rose from zero. */
	busySince: number;
	/** `Date.now()` when this isolate last started a marker write. */
	lastWriteAt: number;
	/** Whether an epoch write has settled that no marker write has covered yet. */
	writtenSinceMarker: boolean;
}

const markerWrite: MarkerWriteState =
	// eslint-disable-next-line typescript/no-unsafe-type-assertion -- globalThis singleton pattern (see request-context.ts)
	(g[MARKER_WRITE_KEY] as MarkerWriteState | undefined) ??
	(() => {
		const s: MarkerWriteState = {
			epochWritesInFlight: 0,
			busySince: 0,
			lastWriteAt: 0,
			writtenSinceMarker: false,
		};
		g[MARKER_WRITE_KEY] = s;
		return s;
	})();

/** Backend writes held by {@link coalesceObjectCacheWrites} until its work ends. */
interface WriteScope {
	/** Each write persists the latest local value when it runs, so one per key suffices. */
	held: Map<string, () => void>;
	closed: boolean;
}

const writeScopes: AsyncLocalStorage<WriteScope> =
	// eslint-disable-next-line typescript/no-unsafe-type-assertion -- globalThis singleton pattern (see request-context.ts)
	(g[WRITE_SCOPE_KEY] as AsyncLocalStorage<WriteScope> | undefined) ??
	(() => {
		const als = new AsyncLocalStorage<WriteScope>();
		g[WRITE_SCOPE_KEY] = als;
		return als;
	})();

/** Invalidations held by {@link deferObjectCacheInvalidations} until its work ends. */
interface InvalidationScope {
	namespaces: Set<string>;
	closed: boolean;
}

const invalidationScopes: AsyncLocalStorage<InvalidationScope> =
	// eslint-disable-next-line typescript/no-unsafe-type-assertion -- globalThis singleton pattern (see request-context.ts)
	(g[INVALIDATION_SCOPE_KEY] as AsyncLocalStorage<InvalidationScope> | undefined) ??
	(() => {
		const als = new AsyncLocalStorage<InvalidationScope>();
		g[INVALIDATION_SCOPE_KEY] = als;
		return als;
	})();

/**
 * Resolve (once per isolate) the configured object-cache backend.
 *
 * Loads `virtual:emdash/object-cache`, which exports `createObjectCache`
 * (`undefined` when no cache is configured) and the serialized
 * `objectCacheConfig`. Returns `null` when the cache is disabled.
 */
async function getBackend(): Promise<ObjectCacheBackend | null> {
	if (holder.initialized) return holder.backend;
	if (holder.initPromise) {
		const age = Date.now() - (holder.initPromiseAt ?? 0);
		const deadline = epochReadDeadline();
		if (age < deadline) {
			return raceInFlightBackendInit(holder.initPromise, deadline - age);
		}
	}

	holder.initPromiseAt = Date.now();
	holder.initPromise = (async () => {
		try {
			const mod: {
				createObjectCache?: CreateObjectCacheBackendFn;
				objectCacheConfig?: ObjectCacheRuntimeConfig;
				// eslint-disable-next-line @typescript-eslint/ban-ts-comment
				// @ts-ignore - virtual module
			} = await import("virtual:emdash/object-cache");

			const config = mod.objectCacheConfig ?? {};
			holder.config = {
				keyPrefix:
					typeof config.keyPrefix === "string" && config.keyPrefix.length > 0
						? config.keyPrefix
						: DEFAULT_KEY_PREFIX,
				defaultTtl:
					typeof config.defaultTtl === "number" && config.defaultTtl > 0
						? config.defaultTtl
						: DEFAULT_TTL_SECONDS,
				revalidate:
					typeof config.revalidate === "number" && config.revalidate >= 0
						? config.revalidate
						: DEFAULT_REVALIDATE_MS,
				timeout:
					typeof config.timeout === "number" && config.timeout >= 0
						? config.timeout
						: DEFAULT_TIMEOUT_MS,
			};

			holder.backend =
				typeof mod.createObjectCache === "function" ? mod.createObjectCache(config) : null;
		} catch (error) {
			// Importing the virtual module fails outside an Astro/Vite context
			// (e.g. unit tests, CLI). Treat as "no cache configured".
			if (import.meta.env?.DEV) {
				console.warn("[object-cache] backend unavailable:", error);
			}
			holder.backend = null;
		}
		holder.initialized = true;
		holder.initPromise = null;
		holder.initPromiseAt = undefined;
		return holder.backend;
	})();

	const started = holder.initPromise;
	after(() =>
		started.then(
			() => undefined,
			() => undefined,
		),
	);

	return started;
}

/**
 * Test-only override of the backend, bypassing the virtual module.
 *
 * Lets unit tests inject an in-memory backend (and optional config) without a
 * full Astro/Vite build. Pass `null` to simulate "no cache configured".
 *
 * @internal
 */
export function __setObjectCacheBackendForTests(
	backend: ObjectCacheBackend | null,
	config?: Partial<BackendHolder["config"]>,
): void {
	holder.initialized = true;
	holder.initPromise = null;
	holder.initPromiseAt = undefined;
	holder.backend = backend;
	holder.config = { ...holder.config, ...config };
	epochCache.clear();
	lastContentWrite.value = 0;
	lastContentWrite.at = 0;
	lastContentWrite.promise = undefined;
	lastContentWrite.promiseAt = undefined;
	contentWritePersist.pending = false;
	changeMarker.marker = null;
	changeMarker.at = 0;
	changeMarker.failed = false;
	changeMarker.promise = undefined;
	changeMarker.promiseAt = undefined;
	markerWrite.epochWritesInFlight = 0;
	markerWrite.busySince = 0;
	markerWrite.lastWriteAt = 0;
	markerWrite.writtenSinceMarker = false;
}

/** @internal */
export function __setObjectCacheBackendInitForTests(
	promise: Promise<ObjectCacheBackend | null>,
	startedAt: number,
): void {
	holder.initialized = false;
	holder.backend = null;
	holder.initPromise = promise;
	holder.initPromiseAt = startedAt;
}

/** Build the backend key for a namespace's epoch anchor. */
function epochKey(namespace: string): string {
	return `${holder.config.keyPrefix}:epoch:${namespace}`;
}

/** Backend key for the shared "last content write" stamp (no short TTL). */
function lastContentWriteKey(): string {
	return `${holder.config.keyPrefix}:last-content-write-at`;
}

/** Backend key for the site-wide change marker (no TTL). */
function changeMarkerKey(): string {
	return `${holder.config.keyPrefix}:epochs-changed`;
}

function parseChangeMarker(raw: string | null): ChangeMarker | null {
	if (raw === null) return null;
	const writtenAt = Number(raw.slice(0, raw.indexOf(".")));
	return Number.isFinite(writtenAt) && writtenAt > 0 ? { token: raw, writtenAt } : null;
}

/**
 * Whether the change marker covers `namespace`. Any visitor can bump the
 * comments epoch, so it neither writes the marker nor relies on it.
 */
function isCoveredByMarker(namespace: string): boolean {
	return namespace !== CacheNamespace.COMMENTS;
}

function isContentNamespace(namespace: string): boolean {
	return namespace.startsWith("content:");
}
/**
 * Build the (epoch-independent) backend key for a cached value.
 *
 * The key is stable across invalidations — the namespace epochs are stored
 * *inside* the value envelope and validated on read, not baked into the key.
 * This lets the value and the epochs be fetched in one parallel round-trip
 * (instead of "read epoch, then read value"), and means an invalidated value
 * is overwritten in place rather than orphaned under a dead epoch-keyed name.
 */
function valueKey(namespaces: readonly string[], key: string): string {
	return `${holder.config.keyPrefix}:${namespaces.join(",")}:${key}`;
}

/**
 * Stored cache envelope: the namespace epochs captured at write time alongside
 * the cached value. A read is a HIT only when every stored epoch still matches
 * the current epoch for its namespace.
 */
interface CacheEnvelope<T> {
	/** Epoch per namespace, in the query's namespace order. */
	e: number[];
	/** The cached value. */
	v: T;
}

function epochsMatch(stored: readonly number[], current: readonly number[]): boolean {
	if (stored.length !== current.length) return false;
	for (let i = 0; i < stored.length; i++) {
		if (stored[i] !== current[i]) return false;
	}
	return true;
}

/**
 * Requests that must always read live data and never populate the cache:
 * draft access, visual edit mode, preview tokens, isolated databases (playground / DO
 * preview, whose schema and content diverge from the configured site), and
 * Astro route-cache fills that must not rebuild a purged page from a stale
 * object-cache snapshot.
 */
function shouldBypass(): boolean {
	const ctx = getRequestContext();
	if (!ctx) return false;
	return (
		ctx.editMode === true ||
		ctx.draftMode === true ||
		ctx.preview !== undefined ||
		ctx.dbIsIsolated === true ||
		ctx.routeCacheFill === true
	);
}

/**
 * Read the current epoch for `namespace`, reusing an isolate-cached value for
 * up to `revalidate` ms. A missing epoch (never bumped) is treated as `0`.
 *
 * Backend errors and stalls are non-fatal: the read is bounded by a timeout,
 * and on failure we fall back to the last known epoch (or `0`), so a flaky or
 * hung cache degrades to "serve whatever's keyed" rather than throwing or
 * hanging.
 */
async function getEpoch(namespace: string, backend: ObjectCacheBackend): Promise<number> {
	const now = Date.now();
	const cached = epochCache.get(namespace);
	if (cached && now - cached.at < holder.config.revalidate) {
		return cached.value;
	}
	if (cached?.promise) {
		// Share the in-flight read only while its owner can still be alive,
		// and never await it bare (a cancelled owner's promise may hang or reject;
		// see epochReadDeadline). Past the deadline, fall through and reclaim
		// with a fresh read — the dead entry is overwritten below.
		const age = now - (cached.promiseAt ?? 0);
		const deadline = epochReadDeadline();
		if (age < deadline) {
			return raceInFlightEpochRead(cached.promise, deadline - age, cached.value);
		}
	}

	// Wait for the marker only when it can spare the epoch read. Otherwise read
	// the epoch straight away, as without a marker.
	if (cached && canVouch(namespace, cached, now)) {
		const marker = await getChangeMarker(backend);
		if (epochCache.get(namespace) !== cached) return getEpoch(namespace, backend);
		// canVouch already ran the settle check for this token.
		if (marker?.token === cached.token) {
			epochCache.set(namespace, { ...cached, at: Date.now() });
			return cached.value;
		}
	}

	// Learn the marker without waiting on it, so later renders can vouch. A
	// known marker is refreshed by the vouch path; an absent one is rechecked
	// here only occasionally, so sites without a marker don't pay a read per
	// render. A failed read is retried after `revalidate`.
	const markerRecheckMs = changeMarker.failed ? holder.config.revalidate : MARKER_MAX_TRUST_MS;
	const markerUnknown =
		holder.config.revalidate > 0 &&
		isCoveredByMarker(namespace) &&
		(changeMarker.at === 0 ||
			(changeMarker.marker === null && now - changeMarker.at >= markerRecheckMs));
	// A read past its deadline may belong to a cancelled request, so it no
	// longer blocks a new one; getChangeMarker replaces it.
	const markerReadPending =
		changeMarker.promise !== undefined && now - (changeMarker.promiseAt ?? 0) < epochReadDeadline();
	if (markerUnknown && !markerReadPending) {
		void getChangeMarker(backend);
	}

	const promise = (async () => {
		let value: number;
		let readOk = true;
		try {
			const raw = await withTimeout(
				backend.get(epochKey(namespace)),
				holder.config.timeout,
				"epoch read",
			);
			const parsed = raw === null ? 0 : Number(raw);
			value = Number.isFinite(parsed) ? parsed : 0;
		} catch {
			value = cached?.value ?? 0;
			readOk = false;
		}
		// A concurrent invalidateObjectCache may have bumped the epoch while this
		// read was in flight. Epochs are monotonic, so never let a stale backend
		// read lower a freshly-bumped local epoch — that would resurrect the very
		// values the bump just invalidated.
		const local = epochCache.get(namespace)?.value ?? 0;
		const merged = Math.max(value, local);
		// Any marker seen so far is safe to record: the settle check against
		// `readAt` rejects a token whose write this read may have missed.
		const token =
			readOk && value >= local && isCoveredByMarker(namespace)
				? changeMarker.marker?.token
				: undefined;
		epochCache.set(namespace, { value: merged, at: Date.now(), readAt: now, token });
		return merged;
	})();

	// Anchor the read on the host's lifetime extender: if the owning request
	// is cancelled mid-await, the anchored copy keeps the read alive so it
	// still settles and its handler replaces this entry with a fresh,
	// promise-free one. Where no extender exists, the deadline reclaim above
	// recovers instead.
	after(() =>
		promise.then(
			() => undefined,
			() => undefined,
		),
	);

	// Concurrent callers share this in-flight read (dedup) — bounded by their
	// own timers via raceInFlightEpochRead, never awaited bare. The timeout
	// above makes a live owner's read settle; `promiseAt` lets callers detect
	// a dead one (cancelled owner) and reclaim.
	epochCache.set(namespace, {
		value: cached?.value ?? 0,
		at: cached?.at ?? 0,
		promise,
		promiseAt: now,
	});
	return promise;
}

/**
 * Whether a stale cached epoch may be revalidated against the change marker
 * instead of being re-read. `revalidate: 0` keeps its promise of reading every
 * epoch on every query.
 *
 * The entry must already pass the settle check against the last marker this
 * isolate saw. A fresh marker read can only confirm that marker or replace it
 * with a newer token the entry cannot match, so otherwise it cannot spare the
 * epoch read.
 */
function canVouch(namespace: string, entry: EpochEntry, now: number): boolean {
	const seen = changeMarker.marker;
	return (
		holder.config.revalidate > 0 &&
		isCoveredByMarker(namespace) &&
		entry.promise === undefined &&
		entry.token !== undefined &&
		entry.readAt !== undefined &&
		now - entry.readAt < MARKER_MAX_TRUST_MS &&
		seen !== null &&
		seen.token === entry.token &&
		entry.readAt >= seen.writtenAt + MARKER_SETTLE_MS
	);
}

/**
 * Read the site-wide change marker, reusing an isolate-cached read for up to
 * `revalidate` ms. Resolves to `null` when the marker is absent, unreadable, or
 * its read stalls, so callers fall back to reading epochs directly. Concurrent
 * callers share one in-flight read, with the same reclaim rules as epochs.
 */
async function getChangeMarker(backend: ObjectCacheBackend): Promise<ChangeMarker | null> {
	const now = Date.now();
	if (changeMarker.at > 0 && now - changeMarker.at < holder.config.revalidate) {
		return changeMarker.marker;
	}
	if (changeMarker.promise) {
		const age = now - (changeMarker.promiseAt ?? 0);
		const deadline = epochReadDeadline();
		if (age < deadline) {
			let timer: ReturnType<typeof setTimeout>;
			const timeout = new Promise<null>((resolve) => {
				timer = setTimeout(resolve, Math.max(deadline - age, 1), null);
			});
			return Promise.race([changeMarker.promise.catch(() => null), timeout]).finally(() =>
				clearTimeout(timer),
			);
		}
	}

	const promise = (async () => {
		let marker: ChangeMarker | null;
		let failed = false;
		try {
			marker = parseChangeMarker(
				await withTimeout(backend.get(changeMarkerKey()), holder.config.timeout, "marker read"),
			);
		} catch {
			marker = null;
			failed = true;
		}
		changeMarker.marker = marker;
		changeMarker.at = Date.now();
		changeMarker.failed = failed;
		changeMarker.promise = undefined;
		changeMarker.promiseAt = undefined;
		return marker;
	})();

	after(() =>
		promise.then(
			() => undefined,
			() => undefined,
		),
	);

	changeMarker.promise = promise;
	changeMarker.promiseAt = now;
	return promise;
}

/** Options for {@link cachedQuery}. */
export interface CachedQueryOptions<T> {
	/**
	 * Invalidation namespace(s). A single string for self-contained data
	 * (`settings`, `menus`), or several when the cached value depends on data
	 * owned by other namespaces — e.g. a content entry hydrates bylines and
	 * taxonomy terms, so it caches under
	 * `[content:posts, "bylines", "taxonomies"]` and is invalidated when *any*
	 * of them is bumped. Every namespace's epoch is folded into the key.
	 */
	namespace: string | readonly string[];
	/** Stable, fully-qualifying cache key *within* the namespace. */
	key: string;
	/** Loader run on a miss (or when caching is disabled/bypassed). */
	load: () => Promise<T>;
	/** TTL override in seconds. Falls back to the configured `defaultTtl`. */
	ttl?: number;
	/**
	 * Predicate gating whether a freshly-loaded value is stored. Defaults to
	 * always-cache. Use it to skip caching error/empty sentinels.
	 */
	cacheable?: (value: T) => boolean;
}

/**
 * Distributed read-through cache around `load`.
 *
 * `T` must be the value as it should be *stored* — i.e. JSON-serializable with
 * the codec's `Date` support, carrying no functions or symbol-keyed props.
 * Callers caching richer objects (content entries) reduce to a serializable
 * snapshot here and rebuild on the way out; see `query.ts`.
 *
 * On a miss or when the cache is disabled/bypassed, this is equivalent to
 * `await load()`. Backend errors never propagate: a failing `get` is a miss, a
 * failing `set` is dropped.
 */
export async function cachedQuery<T>(options: CachedQueryOptions<T>): Promise<T> {
	return cachedQueryWithEpochs(options);
}

/**
 * {@link cachedQuery} that also passes `onEpochs` the namespace epochs the read
 * is checked against and stored under, in namespace order, before the cached
 * value is returned or `load` runs. Not called when the cache is disabled or
 * bypassed.
 *
 * @internal
 */
export async function cachedQueryWithEpochs<T>(
	options: CachedQueryOptions<T> & { onEpochs?: (epochs: readonly number[]) => void },
): Promise<T> {
	const backend = await getBackend();
	if (!backend || shouldBypass()) {
		return options.load();
	}

	const namespaces =
		typeof options.namespace === "string" ? [options.namespace] : options.namespace;
	const fullKey = valueKey(namespaces, options.key);

	// Kick off the value read and every namespace epoch read concurrently — one
	// round-trip instead of "read epochs, then read value". getEpoch never
	// rejects, so awaiting the epochs separately from the value read guarantees
	// we hold the pre-load epochs even when the value read errors or times out.
	// Storing a value under an epoch read *after* load() would mask a write that
	// landed during load(): the stale value would match and be served as a HIT.
	const epochsPromise = Promise.all(namespaces.map((ns) => getEpoch(ns, backend)));
	const rawPromise = withTimeout(backend.get(fullKey), holder.config.timeout, "read").catch(
		() => null,
	);
	const currentEpochs = await epochsPromise;
	options.onEpochs?.(currentEpochs);
	const raw = await rawPromise;
	if (raw !== null) {
		const decoded = decode(raw);
		if (decoded !== undefined) {
			// eslint-disable-next-line typescript/no-unsafe-type-assertion -- value envelope written by this function
			const envelope = decoded as CacheEnvelope<T>;
			if (epochsMatch(envelope.e, currentEpochs)) {
				return envelope.v;
			}
		}
	}

	const value = await options.load();

	const cacheable = options.cacheable ? options.cacheable(value) : true;
	if (cacheable) {
		const ttl = options.ttl ?? holder.config.defaultTtl;
		// Defer the write so it never adds to TTFB. The epochs were captured
		// before load() ran, so a write that invalidated this namespace mid-load
		// correctly orphans the value stored here.
		after(async () => {
			try {
				const encoded = encode({ e: currentEpochs, v: value } satisfies CacheEnvelope<T>);
				await backend.set(fullKey, encoded, ttl);
			} catch (error) {
				if (import.meta.env?.DEV) {
					console.warn("[object-cache] set failed:", error);
				}
			}
		});
	}

	return value;
}

/**
 * Whether an object-cache backend is configured for this runtime, regardless
 * of per-request bypasses (such as preview or route-cache fill).
 */
export async function isObjectCacheConfigured(): Promise<boolean> {
	const backend = await getBackend();
	return backend !== null;
}

/** Whether object-cache reads are active for the current request. */
export async function isObjectCacheActive(): Promise<boolean> {
	const backend = await getBackend();
	return backend !== null && !shouldBypass();
}

/**
 * Stamp the isolate-local + backend "last content write" marker when a
 * content collection namespace is invalidated. Used by DB adapters (Hyperdrive)
 * to briefly prefer uncached SQL after a publish so edge/object caches are not
 * reseeded from a stale query-cache hit.
 */
function stampLastContentWrite(): void {
	const stamp = Math.max(lastContentWrite.value + 1, Date.now());
	lastContentWrite.value = stamp;
	lastContentWrite.at = stamp;
	// Drop any in-flight backend read so it cannot lower a fresher local stamp.
	lastContentWrite.promise = undefined;
	lastContentWrite.promiseAt = undefined;

	scheduleBackendWrite("last-content-write", persistLastContentWrite);
}

function persistLastContentWrite(): void {
	if (contentWritePersist.pending) return;
	contentWritePersist.pending = true;
	after(async () => {
		contentWritePersist.pending = false;
		try {
			const backend = await getBackend();
			if (!backend) return;
			const latest = lastContentWrite.value;
			// Persistent (no TTL) — same contract as epoch anchors.
			await backend.set(lastContentWriteKey(), String(latest));
		} catch (error) {
			console.error("[object-cache] last-content-write stamp failed:", error);
		}
	});
}

/**
 * ms-epoch of the last content-namespace invalidation (`content:*`), or `0`
 * if unknown. Returns `max(local, backend)` so a warm isolate that just
 * published is immediately correct, and cold isolates learn within their
 * `revalidate` window after another isolate stamped the backend.
 */
export async function getLastContentWriteAt(): Promise<number> {
	const local = lastContentWrite.value;
	const now = Date.now();
	// Cache a confirmed miss (`0`) the same way as a positive stamp — otherwise
	// every logged-out request re-reads the backend until the first content write.
	if (now - lastContentWrite.at < holder.config.revalidate) {
		return local;
	}

	const backend = await getBackend();
	if (!backend) return local;

	if (lastContentWrite.promise) {
		const age = now - (lastContentWrite.promiseAt ?? 0);
		const deadline = epochReadDeadline();
		if (age < deadline) {
			return raceInFlightEpochRead(lastContentWrite.promise, deadline - age, local);
		}
	}

	const promise = (async () => {
		let value: number;
		try {
			const raw = await withTimeout(
				backend.get(lastContentWriteKey()),
				holder.config.timeout,
				"last-content-write read",
			);
			const parsed = raw === null ? 0 : Number(raw);
			value = Number.isFinite(parsed) ? parsed : 0;
		} catch {
			value = lastContentWrite.value;
		}
		const merged = Math.max(value, lastContentWrite.value);
		lastContentWrite.value = merged;
		lastContentWrite.at = Date.now();
		lastContentWrite.promise = undefined;
		lastContentWrite.promiseAt = undefined;
		return merged;
	})();

	after(() =>
		promise.then(
			() => undefined,
			() => undefined,
		),
	);

	lastContentWrite.promise = promise;
	lastContentWrite.promiseAt = now;
	return promise;
}

/**
 * Invalidate every cached value in `namespace` by bumping its epoch.
 *
 * Sync and non-blocking: the local epoch is stamped immediately (so the
 * writing isolate is instantly consistent) and the backend write is deferred
 * via `after`, or held until the work ends inside
 * {@link coalesceObjectCacheWrites}. Other isolates pick up the new epoch
 * within their `revalidate` window after that write. No-ops when the cache is
 * disabled. Inside {@link deferObjectCacheInvalidations} the bump waits until
 * that scope ends.
 *
 * With `waitForPersist: true`, returns a promise that settles after the backend
 * write attempt, bypassing any coalescing scope. Await it before purging routes.
 * The change marker is still written in the background, so marker-vouching
 * readers may keep reusing an old epoch until that marker update is visible.
 * Backend failures are logged, not thrown; backend propagation delays and other
 * isolates' `revalidate` windows still apply. Transaction-deferred invalidations
 * are only queued, even with this option; await persistence after the transaction
 * scope has settled, not from inside it.
 *
 * Content namespaces (`content:*`) also stamp {@link getLastContentWriteAt}.
 */
export function invalidateObjectCache(namespace: string): void;
export function invalidateObjectCache(
	namespace: string,
	options: { waitForPersist: true },
): Promise<void>;
export function invalidateObjectCache(
	namespace: string,
	options?: { waitForPersist: true },
): void | Promise<void> {
	const deferred = invalidationScopes.getStore();
	if (deferred && !deferred.closed) {
		deferred.namespaces.add(namespace);
		return options?.waitForPersist ? Promise.resolve() : undefined;
	}

	// Monotonic so two writes in the same millisecond still produce distinct
	// epochs — otherwise the second write reuses the first's stamp and its
	// stale entries survive.
	const prev = epochCache.get(namespace)?.value ?? 0;
	const stamp = Math.max(prev + 1, Date.now());
	// Optimistic local bump: keep this isolate consistent without a round-trip.
	epochCache.set(namespace, { value: stamp, at: stamp });

	if (isContentNamespace(namespace)) {
		stampLastContentWrite();
	}

	if (options?.waitForPersist) {
		writeScopes.getStore()?.held.delete(`epoch:${namespace}`);
		return persistEpoch(namespace, stamp);
	}
	scheduleBackendWrite(`epoch:${namespace}`, () => {
		void persistEpoch(namespace, stamp);
	});
}

function persistEpoch(namespace: string, stamp: number): Promise<void> {
	// Coalesce repeated bumps of the same namespace within a tick into a single
	// backend write that persists the latest epoch.
	const pending = pendingBumps.get(namespace);
	if (pending) return pending;
	const covered = isCoveredByMarker(namespace);
	if (covered && markerWrite.epochWritesInFlight++ === 0) markerWrite.busySince = Date.now();
	let backend: ObjectCacheBackend | null = null;
	const write = async () => {
		pendingBumps.delete(namespace);
		try {
			backend = await getBackend();
			if (!backend) return;
			const latest = epochCache.get(namespace)?.value ?? stamp;
			// Epoch anchors are persistent (no TTL) — they must outlive the
			// value keys they invalidate.
			await withTimeout(
				backend.set(epochKey(namespace), String(latest)),
				holder.config.timeout,
				"epoch write",
			);
		} catch (error) {
			console.error("[object-cache] epoch bump failed for", namespace, error);
		}
	};
	const task = Promise.resolve().then(write);
	pendingBumps.set(namespace, task);
	// Marker retries must not delay a caller waiting for the epoch write.
	after(async () => {
		await task;
		if (covered) {
			markerWrite.epochWritesInFlight--;
			// A failed or timed-out write still needs a marker: the backend may
			// stop waiting on a write that then lands anyway.
			if (backend) markerWrite.writtenSinceMarker = true;
			// The last write in flight rewrites the marker. Under a steady stream
			// of overlapping writes that may never come, so a long busy period
			// also rewrites it about once per KV write window.
			const sinceMarker = Date.now() - Math.max(markerWrite.busySince, markerWrite.lastWriteAt);
			if (
				backend &&
				markerWrite.writtenSinceMarker &&
				(markerWrite.epochWritesInFlight === 0 || sinceMarker >= MARKER_RETRY_MS)
			) {
				await writeChangeMarker(backend);
			}
		}
	});
	return task;
}

/**
 * Rewrite the change marker. Runs after epoch writes settle, whether they
 * succeeded or not. If the marker lands before an epoch, the settle check
 * covers it: no epoch read within `MARKER_SETTLE_MS` of the marker's write is
 * vouched for, so isolates keep re-reading until they see the new epoch.
 */
async function writeChangeMarker(backend: ObjectCacheBackend): Promise<void> {
	markerWrite.lastWriteAt = Date.now();
	markerWrite.writtenSinceMarker = false;
	const write = () => backend.set(changeMarkerKey(), `${Date.now()}.${crypto.randomUUID()}`);
	try {
		await write();
	} catch {
		try {
			await new Promise((resolve) => setTimeout(resolve, MARKER_RETRY_MS));
			await write();
		} catch (error) {
			markerWrite.writtenSinceMarker = true;
			console.error("[object-cache] change marker write failed:", error);
		}
	}
}

function scheduleBackendWrite(key: string, write: () => void): void {
	const scope = writeScopes.getStore();
	if (scope && !scope.closed) {
		scope.held.set(key, write);
		return;
	}
	write();
}

/**
 * Run a bulk write, such as applying a seed, with its backend epoch writes held
 * until it settles. Invalidations inside `fn` still stamp the local epochs
 * immediately; the backend then receives one write per namespace, carrying the
 * latest epoch, whether `fn` resolves or throws. Without this, every entry
 * rewrites the same few keys, and KV accepts about one write per second per key.
 *
 * Other isolates see none of these invalidations until `fn` ends, so don't wrap
 * work that purges edge-cached pages part-way through: a page rebuilt after
 * such a purge would still read the old epoch. If the invocation is killed
 * before `fn` settles, the held writes are lost with it, and other isolates
 * keep their cached values until those expire.
 */
export async function coalesceObjectCacheWrites<T>(fn: () => Promise<T>): Promise<T> {
	const scope: WriteScope = { held: new Map(), closed: false };
	try {
		return await writeScopes.run(scope, fn);
	} finally {
		// Deferred work started inside `fn` can still invalidate after this point;
		// it sees the closed scope and writes through.
		scope.closed = true;
		for (const write of scope.held.values()) write();
	}
}

/**
 * Run a database transaction with its invalidations held until it settles.
 *
 * A bump inside the transaction would land before its writes are visible to
 * other connections: a concurrent read would capture the new epoch, load the
 * uncommitted (old) rows and cache them under that epoch, where they stay a
 * HIT until the next write or the TTL. Bumping once `fn` settles orphans
 * anything read while it ran. Nested scopes join the outermost one.
 */
export async function deferObjectCacheInvalidations<T>(fn: () => Promise<T>): Promise<T> {
	const outer = invalidationScopes.getStore();
	if (outer && !outer.closed) return fn();

	const scope: InvalidationScope = { namespaces: new Set(), closed: false };
	try {
		return await invalidationScopes.run(scope, fn);
	} finally {
		scope.closed = true;
		for (const namespace of scope.namespaces) invalidateObjectCache(namespace);
	}
}

/**
 * Fixed namespaces for data shared across collections. Content reads fold the
 * `BYLINES` and `TAXONOMIES` epochs into their keys (via {@link cachedQuery})
 * because entries hydrate byline and taxonomy-term data — so renaming an
 * author or a category correctly invalidates every cached entry that displays
 * it, without tracking which collections reference it.
 */
export const CacheNamespace = {
	SETTINGS: "settings",
	MENUS: "menus",
	TAXONOMIES: "taxonomies",
	TAXONOMY_TERMS: "taxonomy-terms:v1",
	BYLINES: "bylines",
	/** Collection schema/metadata (label, supports, commentsEnabled, fields). */
	SCHEMA: "schema",
	/** Public (approved) comments. */
	COMMENTS: "comments",
	/** Widget areas and their widgets. */
	WIDGETS: "widgets",
} as const;

/** Namespace for a content collection's cached queries. */
export function contentNamespace(collection: string): string {
	return `content:v2:${collection}`;
}

function legacyContentNamespace(collection: string): string {
	return `content:${collection}`;
}

/**
 * Content epochs carried by current cache entries. The versioned namespace
 * makes snapshots written before the current cache format unreachable.
 */
export function contentCacheNamespaces(collection: string): readonly string[] {
	return [contentNamespace(collection)];
}

function contentInvalidationNamespaces(collection: string): readonly string[] {
	// Keep bumping the legacy epoch so older readers remain safe during rolling
	// deploys, but current readers no longer fetch that compatibility key.
	return [contentNamespace(collection), legacyContentNamespace(collection)];
}

/**
 * Namespaces a content read depends on: the collection itself plus the shared
 * byline/taxonomy data folded into each entry.
 */
export function contentNamespaces(collection: string): readonly string[] {
	return [...contentCacheNamespaces(collection), CacheNamespace.BYLINES, CacheNamespace.TAXONOMIES];
}

/**
 * Invalidate all cached reads (list + entry) for a content collection.
 * Call from every write path that mutates rows in `ec_<collection>`.
 */
export function invalidateCollectionCache(collection: string): void {
	for (const namespace of contentInvalidationNamespaces(collection)) {
		invalidateObjectCache(namespace);
	}
}

/** Invalidate cached taxonomy definitions/terms and all content that hydrates them. */
export function invalidateTaxonomyObjectCache(): void {
	invalidateObjectCache(CacheNamespace.TAXONOMIES);
	invalidateObjectCache(CacheNamespace.TAXONOMY_TERMS);
}

/** Invalidate cached reads that depend on taxonomy assignments. */
export function invalidateTaxonomyAssignmentsObjectCache(): void {
	invalidateObjectCache(CacheNamespace.TAXONOMIES);
}

/** Invalidate cached bylines and all content that hydrates them. */
export function invalidateBylineObjectCache(): void {
	invalidateObjectCache(CacheNamespace.BYLINES);
}

/** Invalidate cached navigation menus. */
export function invalidateMenuObjectCache(): void {
	invalidateObjectCache(CacheNamespace.MENUS);
}

/** Invalidate cached widget areas; optionally await persistence before purging routes. */
export function invalidateWidgetObjectCache(): void;
export function invalidateWidgetObjectCache(options: { waitForPersist: true }): Promise<void>;
export function invalidateWidgetObjectCache(options?: {
	waitForPersist: true;
}): void | Promise<void> {
	if (options?.waitForPersist) {
		return invalidateObjectCache(CacheNamespace.WIDGETS, options);
	}
	invalidateObjectCache(CacheNamespace.WIDGETS);
}

/** Invalidate cached collection schema/metadata reads (e.g. getCollectionInfo). */
export function invalidateSchemaObjectCache(): void {
	invalidateObjectCache(CacheNamespace.SCHEMA);
}

/** Invalidate cached public comment reads. */
export function invalidateCommentObjectCache(): void {
	invalidateObjectCache(CacheNamespace.COMMENTS);
}

export type {
	ObjectCacheBackend,
	ObjectCacheDescriptor,
	ObjectCacheRuntimeConfig,
} from "./types.js";
