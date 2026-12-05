/**
 * Bounds how many image transforms run at once in a single process. Each one
 * holds the whole source in memory and occupies the image library's worker
 * threads, so the rest wait their turn and a full queue is turned away.
 *
 * Images loaded over the network have a pool of their own, so a slow origin
 * can only hold up other network images.
 */

const MAX_ACTIVE = 2;
const MAX_WAITING = 64;

interface LimiterState {
	active: number;
	waiting: Array<() => void>;
}

const LOCAL_STATE_KEY = Symbol.for("emdash:image-transform-limiter");
const NETWORK_STATE_KEY = Symbol.for("emdash:image-transform-limiter:network");
const g = globalThis as Record<symbol, unknown>;

function state(key: symbol): LimiterState {
	// eslint-disable-next-line typescript/no-unsafe-type-assertion -- globalThis singleton pattern (see request-context.ts)
	return (g[key] ??= { active: 0, waiting: [] }) as LimiterState;
}

async function acquire(key: symbol): Promise<(() => void) | null> {
	const limiter = state(key);
	if (limiter.active >= MAX_ACTIVE) {
		if (limiter.waiting.length >= MAX_WAITING) return null;
		await new Promise<void>((resolve) => limiter.waiting.push(resolve));
	} else {
		limiter.active++;
	}

	let released = false;
	return () => {
		if (released) return;
		released = true;
		const next = limiter.waiting.shift();
		// A waiting request inherits the slot, so `active` is unchanged.
		if (next) next();
		else limiter.active--;
	};
}

/**
 * Waits for a transform slot and resolves with its release function, or with
 * `null` when too many requests are already waiting.
 */
export function acquireTransformSlot(): Promise<(() => void) | null> {
	return acquire(LOCAL_STATE_KEY);
}

/** Like {@link acquireTransformSlot}, for an image fetched over the network. */
export function acquireNetworkImageSlot(): Promise<(() => void) | null> {
	return acquire(NETWORK_STATE_KEY);
}
