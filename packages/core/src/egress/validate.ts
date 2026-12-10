/**
 * URL and DNS checks for outbound requests to public hosts.
 */

import { classifyHost, isIpLiteral } from "./address.js";
import { isCloudflareWorkersRuntime } from "./transport.js";

const IPV6_BRACKET_PATTERN = /^\[|\]$/g;
const ALLOWED_SCHEMES = new Set(["http:", "https:"]);

/** Error thrown when an outbound request is refused by its host policy. */
export class SsrfError extends Error {
	code = "SSRF_BLOCKED" as const;

	constructor(message: string) {
		super(message);
		this.name = "SsrfError";
	}
}

/** Parse a URL and require an http: or https: scheme. */
export function parseHttpUrl(url: string | URL): URL {
	let parsed: URL;
	try {
		parsed = new URL(url);
	} catch {
		throw new SsrfError("Invalid URL");
	}
	if (!ALLOWED_SCHEMES.has(parsed.protocol)) {
		throw new SsrfError(`Scheme '${parsed.protocol}' is not allowed`);
	}
	return parsed;
}

/**
 * Validate a URL's scheme, hostname, and literal address.
 *
 * A hostname that passes still needs DNS validation before dispatch; see
 * `resolveAndValidateExternalUrlTarget`.
 *
 * @throws SsrfError if the URL targets a non-public host
 */
export function validateExternalUrl(url: string | URL): URL {
	const parsed = parseHttpUrl(url);
	switch (classifyHost(parsed.hostname)) {
		case "internal-name":
			throw new SsrfError("URLs targeting internal hosts are not allowed");
		case "wildcard-dns":
			throw new SsrfError("URLs targeting wildcard DNS services are not allowed");
		case "non-public-address":
			throw new SsrfError("URLs targeting non-public IP addresses are not allowed");
		case "public-address":
		case "hostname":
			return parsed;
	}
}

// ---------------------------------------------------------------------------
// DNS
// ---------------------------------------------------------------------------

/**
 * A resolver that maps a hostname to a list of IPv4/IPv6 addresses.
 * Injectable so callers can stub it in tests or use a different DoH endpoint.
 */
export type DnsResolver = (hostname: string) => Promise<string[]>;

let defaultResolver: DnsResolver | null = null;
let systemResolverOverride: DnsResolver | null = null;

/** Override the default DNS resolver. Returns the previous value. */
export function setDefaultDnsResolver(resolver: DnsResolver | null): DnsResolver | null {
	const previous = defaultResolver;
	defaultResolver = resolver;
	return previous;
}

/** Override only the resolver for `dns: "system"` policies. Returns the previous value. */
export function setSystemDnsResolver(resolver: DnsResolver | null): DnsResolver | null {
	const previous = systemResolverOverride;
	systemResolverOverride = resolver;
	return previous;
}

/** Timeout for a single DoH request, in milliseconds. */
const DOH_TIMEOUT_MS = 3000;

/** Default DoH endpoint — Cloudflare's public resolver. */
const DEFAULT_DOH_URL = "https://cloudflare-dns.com/dns-query";

interface DohAnswer {
	type: number;
	data: string;
}

interface DohResponse {
	Status: number;
	Answer: DohAnswer[];
}

function hasProperty<K extends string>(obj: unknown, key: K): obj is Record<K, unknown> {
	return typeof obj === "object" && obj !== null && key in obj;
}

/**
 * Narrow an unknown JSON body to a DohResponse. A malformed body is
 * indistinguishable from a failure and must not be treated as empty.
 */
function parseDohResponse(raw: unknown): DohResponse {
	if (!hasProperty(raw, "Status") || typeof raw.Status !== "number") {
		throw new Error("DoH response missing Status field");
	}
	const answers: DohAnswer[] = [];
	if (hasProperty(raw, "Answer") && Array.isArray(raw.Answer)) {
		for (const entry of raw.Answer) {
			if (
				hasProperty(entry, "type") &&
				typeof entry.type === "number" &&
				Number.isInteger(entry.type) &&
				hasProperty(entry, "data") &&
				typeof entry.data === "string"
			) {
				answers.push({ type: entry.type, data: entry.data });
			}
		}
	}
	return { Status: raw.Status, Answer: answers };
}

/**
 * Resolve a hostname via DNS over HTTPS (Cloudflare). Returns all A and AAAA
 * records. Works in both Workers and Node without requiring node:dns.
 *
 * Fails closed: any network error, non-2xx response, or DNS rcode other than
 * 0 or NXDOMAIN rejects, so the caller treats the host as refused.
 */
export const cloudflareDohResolver: DnsResolver = async (hostname) => {
	async function query(type: "A" | "AAAA"): Promise<string[]> {
		const expectedAnswerType = type === "A" ? 1 : 28;
		const params = new URLSearchParams({ name: hostname, type });
		const controller = new AbortController();
		const timeout = setTimeout(() => controller.abort(), DOH_TIMEOUT_MS);
		try {
			const response = await globalThis.fetch(`${DEFAULT_DOH_URL}?${params.toString()}`, {
				headers: { Accept: "application/dns-json" },
				signal: controller.signal,
			});
			if (!response.ok) {
				throw new Error(`DoH lookup failed: ${response.status}`);
			}
			const raw = await response.json();
			const body = parseDohResponse(raw);
			// NXDOMAIN (3) means the name does not exist. Any other non-zero
			// status is ambiguous: a resolver that hides records from us may
			// still return them to the connection's resolver.
			if (body.Status === 3) return [];
			if (body.Status !== 0) {
				throw new Error(`DoH ${type} lookup failed: rcode=${body.Status}`);
			}
			// Answers include CNAME records whose data is a hostname.
			return body.Answer.filter((answer) => answer.type === expectedAnswerType)
				.map((answer) => answer.data)
				.filter(isIpLiteral);
		} finally {
			clearTimeout(timeout);
		}
	}

	const [a, aaaa] = await Promise.all([query("A"), query("AAAA")]);
	return [...a, ...aaaa];
};

export interface ResolvedExternalUrlTarget {
	url: URL;
	addresses: readonly string[];
}

/**
 * Which resolver answers for a hostname: DNS over HTTPS through Cloudflare,
 * or the operating system's resolver. Workers have no system resolver and
 * always use DNS over HTTPS.
 */
export type DnsSource = "doh" | "system";

const NOT_FOUND_CODES = new Set(["ENOTFOUND", "ENODATA"]);

/** Every A and AAAA address the operating system's resolver returns. */
export const systemDnsResolver: DnsResolver = async (hostname) => {
	const { lookup } = await import("node:dns/promises");
	try {
		const answers = await lookup(hostname, { all: true, verbatim: true });
		return answers.map((answer) => answer.address);
	} catch (error) {
		const code = error instanceof Error && "code" in error ? error.code : undefined;
		if (typeof code === "string" && NOT_FOUND_CODES.has(code)) return [];
		throw error;
	}
};

function selectResolver(options?: { resolver?: DnsResolver; dns?: DnsSource }): DnsResolver {
	if (options?.resolver) return options.resolver;
	if (defaultResolver) return defaultResolver;
	if (options?.dns === "system" && !isCloudflareWorkersRuntime()) {
		return systemResolverOverride ?? systemDnsResolver;
	}
	return cloudflareDohResolver;
}

const VALIDATED_TARGETS = Symbol.for("emdash.egress.validatedTargets");

function validatedTargetSet(): WeakSet<ResolvedExternalUrlTarget> {
	let set: unknown = Reflect.get(globalThis, VALIDATED_TARGETS);
	if (!(set instanceof WeakSet)) {
		set = new WeakSet<ResolvedExternalUrlTarget>();
		Reflect.set(globalThis, VALIDATED_TARGETS, set);
	}
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- only this module adds to the set
	return set as WeakSet<ResolvedExternalUrlTarget>;
}

/** Whether a target came from `resolveAndValidateExternalUrlTarget`. */
export function isValidatedTarget(target: ResolvedExternalUrlTarget): boolean {
	return validatedTargetSet().has(target);
}

/**
 * Validate a URL that a forward proxy will connect to. Every address the
 * hostname resolves to here must be public. A name that does not resolve here
 * passes, because the proxy may resolve names this host cannot.
 */
export async function validateProxiedUrl(
	url: string | URL,
	options?: { resolver?: DnsResolver; dns?: DnsSource },
): Promise<URL> {
	const parsed = validateExternalUrl(url);
	const hostname = parsed.hostname.replace(IPV6_BRACKET_PATTERN, "");
	if (isIpLiteral(hostname)) return parsed;

	let addresses: string[];
	try {
		addresses = await selectResolver(options)(hostname);
	} catch {
		return parsed;
	}
	for (const ip of addresses) {
		if (!isIpLiteral(ip)) {
			throw new SsrfError("Hostname resolver returned a non-IP address");
		}
		if (classifyHost(ip) !== "public-address") {
			throw new SsrfError("Hostname resolves to a non-public IP address");
		}
	}
	return parsed;
}

/**
 * Validate a URL and return the public addresses approved for the
 * connection. Every address the hostname resolves to must be public.
 *
 * Fails closed: if resolution fails or returns no records, throws SsrfError.
 * The addresses only protect the request if the connection uses them;
 * `hostFetch` does that on Node.js.
 */
export async function resolveAndValidateExternalUrlTarget(
	url: string | URL,
	options?: { resolver?: DnsResolver; dns?: DnsSource },
): Promise<ResolvedExternalUrlTarget> {
	const parsed = validateExternalUrl(url);
	const hostname = parsed.hostname.replace(IPV6_BRACKET_PATTERN, "");

	if (isIpLiteral(hostname)) {
		const target = { url: parsed, addresses: [hostname] };
		validatedTargetSet().add(target);
		return target;
	}

	const resolver = selectResolver(options);

	let addresses: string[];
	try {
		addresses = await resolver(hostname);
	} catch (error) {
		throw new SsrfError(
			`Could not resolve hostname: ${error instanceof Error ? error.message : String(error)}`,
		);
	}

	if (addresses.length === 0) {
		throw new SsrfError("Hostname resolved to no addresses");
	}

	for (const ip of addresses) {
		if (!isIpLiteral(ip)) {
			throw new SsrfError("Hostname resolver returned a non-IP address");
		}
		if (classifyHost(ip) !== "public-address") {
			throw new SsrfError("Hostname resolves to a non-public IP address");
		}
	}

	const target = { url: parsed, addresses };
	validatedTargetSet().add(target);
	return target;
}

/** Validate a URL and its DNS answer. See `resolveAndValidateExternalUrlTarget`. */
export async function resolveAndValidateExternalUrl(
	url: string | URL,
	options?: { resolver?: DnsResolver },
): Promise<URL> {
	return (await resolveAndValidateExternalUrlTarget(url, options)).url;
}
