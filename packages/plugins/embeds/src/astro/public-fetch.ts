import { AsyncLocalStorage } from "node:async_hooks";

import { createGuardedFetch, PUBLIC_HOSTS } from "emdash/internal/egress";

const STATE_KEY = Symbol.for("emdash:plugin-embeds:public-fetch");
const TIMEOUT_MS = 10_000;
const MAX_RESPONSE_BYTES = 5 * 1024 * 1024;

type Fetch = typeof globalThis.fetch;

interface ScopeState {
	scope: AsyncLocalStorage<Fetch>;
	wrapper?: Fetch;
}

const guardedFetch = createGuardedFetch(PUBLIC_HOSTS, {
	timeoutMs: TIMEOUT_MS,
	maxResponseBytes: MAX_RESPONSE_BYTES,
	label: "Embed",
});

/**
 * The embed libraries call the global `fetch` themselves and accept no fetch
 * of their own, so the global is wrapped: inside a scope it sends the request
 * through the public-hosts policy, and elsewhere it is unchanged. The wrapper
 * is installed again if something has since replaced the global. The guarded
 * request runs outside the scope because on some runtimes it reaches the
 * network through the global `fetch` itself.
 */
function scopeState(): ScopeState {
	const store = globalThis as Record<symbol, ScopeState | undefined>;
	const state = (store[STATE_KEY] ??= { scope: new AsyncLocalStorage<Fetch>() });
	if (globalThis.fetch !== state.wrapper) {
		const original = globalThis.fetch.bind(globalThis);
		const { scope } = state;
		const wrapper: Fetch = (input, init) => {
			const scoped = scope.getStore();
			return scoped ? scope.exit(() => scoped(input, init)) : original(input, init);
		};
		globalThis.fetch = wrapper;
		state.wrapper = wrapper;
	}
	return state;
}

/**
 * Runs `render` so that every `fetch` it makes, directly or through a
 * library, must reach a public address.
 */
export function withPublicFetch<T>(render: () => Promise<T>): Promise<T> {
	return scopeState().scope.run(guardedFetch, render);
}
