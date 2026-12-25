/**
 * Shared utility helpers used across multiple modules.
 */

import { configuredOrigin, createGuardedFetch, PUBLIC_HOSTS } from "emdash/internal/egress";

/**
 * Type guard for narrowing `unknown` to `Record<string, unknown>` so
 * subsequent `value["key"]` accesses are typesafe without an `as` cast.
 * Excludes arrays (which are also `typeof === "object"`) so consumers
 * checking for "JSON-shaped object" get what they expect.
 */
export function isPlainObject(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * A `fetch` for hosts that records, DID documents and handles name: PDSes,
 * `did:web` hosts, handle domains and labelers. Every hop must reach a public
 * address. Pass it wherever a library wants a `fetch` callable.
 */
export const publicFetch: typeof globalThis.fetch = createGuardedFetch(PUBLIC_HOSTS, {
	label: "Aggregator",
});

/**
 * A `fetch` limited to the origins of the given URLs, for fixed services and
 * services the operator configures, such as the PLC directory or the relay.
 */
export function configuredFetch(...urls: string[]): typeof globalThis.fetch {
	return createGuardedFetch(configuredOrigin(...urls), { label: "Aggregator" });
}

/**
 * Pull the verified record's CID out of a JSON-stringified
 * `signature_metadata` column value. Returns null on malformed input
 * (missing column, non-JSON, missing `cid` key) — callers decide what
 * to do; in writer-controlled data this never happens, but the
 * fallback keeps read-side comparisons robust against future schema
 * drift.
 */
export function parseSignatureMetadataCid(signatureMetadata: string | null): string | null {
	if (signatureMetadata === null) return null;
	try {
		const parsed: unknown = JSON.parse(signatureMetadata);
		if (isPlainObject(parsed) && typeof parsed["cid"] === "string") return parsed["cid"];
	} catch {
		// fall through
	}
	return null;
}
