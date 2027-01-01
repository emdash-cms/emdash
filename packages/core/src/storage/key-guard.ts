/** Storage prefix reserved for staged site transfers. */
export const TRANSFER_STORAGE_PREFIX = "transfers/";

/** Prefixes the public media routes and image endpoint must never serve. */
export const PRIVATE_STORAGE_PREFIXES: readonly string[] = Object.freeze([
	"backups/",
	TRANSFER_STORAGE_PREFIX,
]);

/**
 * Normalize a storage key for prefix guards, or return null when the key is
 * not a plain relative key: a leading `/` or `\`, any backslash, an empty
 * segment, or a `.`/`..` segment. The result is lowercased because some
 * storage backends treat keys case-insensitively. Guards must refuse keys
 * this returns null for.
 */
export function normalizeStorageKeyForGuard(key: string): string | null {
	if (key.length === 0 || key.includes("\\")) return null;
	const segments = key.split("/");
	for (const segment of segments) {
		if (segment === "" || segment === "." || segment === "..") return null;
	}
	return key.toLowerCase();
}

/**
 * Whether a public route must refuse `key`: it is not a plain relative key
 * or it falls under one of `prefixes`.
 */
export function isRefusedStorageKey(
	key: string,
	prefixes: readonly string[] = PRIVATE_STORAGE_PREFIXES,
): boolean {
	const normalized = normalizeStorageKeyForGuard(key);
	return normalized === null || prefixes.some((prefix) => normalized.startsWith(prefix));
}
