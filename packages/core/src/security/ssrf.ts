/**
 * Address and redirect checks for outbound HTTP requests. The checks live in
 * `src/egress/`; this module keeps the names existing callers import.
 */

import { resolveAndValidateExternalUrl, type DnsResolver, SsrfError } from "../egress/validate.js";

export { normalizeIPv6MappedToIPv4, parseIpv6 } from "../egress/address.js";
export {
	cloudflareDohResolver,
	resolveAndValidateExternalUrl,
	resolveAndValidateExternalUrlTarget,
	setDefaultDnsResolver,
	SsrfError,
	validateExternalUrl,
	type DnsResolver,
	type ResolvedExternalUrlTarget,
} from "../egress/validate.js";

/** Maximum number of redirects to follow in ssrfSafeFetch */
const MAX_REDIRECTS = 5;

/**
 * Fetch a URL with SSRF protection on redirects.
 *
 * Uses `redirect: "manual"` to intercept redirects and re-validate each
 * redirect target against SSRF rules before following it. This prevents
 * an attacker from setting up an allowed external URL that redirects to
 * an internal IP (e.g. 169.254.169.254 for cloud metadata).
 *
 * @throws SsrfError if the initial URL or any redirect target is internal
 */
/** Headers that must be stripped when a redirect crosses origins */
const CREDENTIAL_HEADERS = ["authorization", "cookie", "proxy-authorization"];

export async function ssrfSafeFetch(
	url: string,
	init?: RequestInit,
	options?: { resolver?: DnsResolver; httpsOnly?: boolean },
): Promise<Response> {
	let currentUrl = url;
	let currentInit = init;

	for (let i = 0; i <= MAX_REDIRECTS; i++) {
		const validated = await resolveAndValidateExternalUrl(currentUrl, options);
		if (options?.httpsOnly === true && validated.protocol !== "https:") {
			throw new SsrfError("Only HTTPS URLs are allowed");
		}

		const response = await globalThis.fetch(currentUrl, {
			...currentInit,
			redirect: "manual",
		});

		// Not a redirect -- return directly
		if (response.status < 300 || response.status >= 400) {
			return response;
		}

		// Extract redirect target
		const location = response.headers.get("Location");
		if (!location) {
			return response;
		}

		// Resolve relative redirects against the current URL
		const previousOrigin = new URL(currentUrl).origin;
		currentUrl = new URL(location, currentUrl).href;
		const nextOrigin = new URL(currentUrl).origin;

		// Strip credential headers on cross-origin redirects
		if (previousOrigin !== nextOrigin && currentInit) {
			currentInit = stripCredentialHeaders(currentInit);
		}
	}

	throw new SsrfError(`Too many redirects (max ${MAX_REDIRECTS})`);
}

/**
 * Return a copy of init with credential headers removed.
 */
export function stripCredentialHeaders(init: RequestInit): RequestInit {
	if (!init.headers) return init;

	const headers = new Headers(init.headers);
	for (const name of CREDENTIAL_HEADERS) {
		headers.delete(name);
	}

	return { ...init, headers };
}
