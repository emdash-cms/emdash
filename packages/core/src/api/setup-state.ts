/**
 * Per-isolate knowledge that setup has finished.
 *
 * Set from checks that already read the setup flag and the user count, so
 * knowing it costs no query. Setup only moves forward outside `astro dev`,
 * so once set it stays true for the isolate's lifetime.
 *
 * Stored on globalThis behind a Symbol key so it is shared when the bundler
 * duplicates this module across SSR chunks.
 */

const SETUP_COMPLETE_KEY = Symbol.for("emdash:setup-complete");
const store = globalThis as Record<symbol, unknown>;

/**
 * Setup routes that do nothing once setup has finished. `setup/status` is
 * not listed: the admin's setup screen calls it to learn that setup is done.
 */
const SETUP_ONLY_ROUTES = new Set([
	"/_emdash/api/setup",
	"/_emdash/api/setup/admin",
	"/_emdash/api/setup/admin/verify",
]);

export function isSetupKnownComplete(): boolean {
	return store[SETUP_COMPLETE_KEY] === true;
}

export function markSetupComplete(): void {
	store[SETUP_COMPLETE_KEY] = true;
}

/** For `setup/dev-reset`, which returns the site to the pre-setup state. */
export function clearSetupComplete(): void {
	store[SETUP_COMPLETE_KEY] = false;
}

/** `pathname` has the base path removed. */
export function isSetupOnlyRoute(pathname: string): boolean {
	const normalized =
		pathname.length > 1 && pathname.endsWith("/") ? pathname.slice(0, -1) : pathname;
	return SETUP_ONLY_ROUTES.has(normalized);
}
