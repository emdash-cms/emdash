/**
 * Address and redirect checks for outbound HTTP requests. The checks live in
 * `src/egress/`; this module keeps the names existing callers import.
 */

import { hostFetch, PUBLIC_HOSTS } from "../egress/host-fetch.js";
import type { DnsResolver } from "../egress/validate.js";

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

/** Headers that must be stripped when a redirect crosses origins */
const CREDENTIAL_HEADERS = ["authorization", "cookie", "proxy-authorization"];

/**
 * Fetch a public URL, following up to five redirects. Equivalent to
 * `hostFetch(url, PUBLIC_HOSTS, ...)`.
 *
 * @throws SsrfError if the initial URL or any redirect target is not public
 */
export async function ssrfSafeFetch(
	url: string,
	init?: RequestInit,
	options?: { resolver?: DnsResolver; httpsOnly?: boolean },
): Promise<Response> {
	const { redirect: _redirect, window: _window, ...rest } = init ?? {};
	return hostFetch(url, PUBLIC_HOSTS, {
		...rest,
		maxRedirects: MAX_REDIRECTS,
		resolver: options?.resolver,
		httpsOnly: options?.httpsOnly,
	});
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
