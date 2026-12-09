/**
 * The address classifier for outbound requests: decides whether a hostname or
 * an IP address is a public destination.
 */

const IPV4_PART_PATTERN = /^(?:0|[1-9]\d{0,2})$/;
const IPV6_PART_PATTERN = /^[0-9a-f]{1,4}$/i;

interface Ipv4Range {
	start: number;
	end: number;
}

function ip4ToNum(a: number, b: number, c: number, d: number): number {
	return ((a << 24) | (b << 16) | (c << 8) | d) >>> 0;
}

function ipv4Range(a: number, b: number, c: number, d: number, prefixLength: number): Ipv4Range {
	const start = ip4ToNum(a, b, c, d);
	const size = 2 ** (32 - prefixLength);
	return { start, end: start + size - 1 };
}

/** IPv4 ranges that are not globally reachable unicast destinations. */
const NON_PUBLIC_IPV4_RANGES: Ipv4Range[] = [
	ipv4Range(0, 0, 0, 0, 8), // current network
	ipv4Range(10, 0, 0, 0, 8), // private use
	ipv4Range(100, 64, 0, 0, 10), // shared address space
	ipv4Range(127, 0, 0, 0, 8), // loopback
	ipv4Range(169, 254, 0, 0, 16), // link-local, including cloud metadata endpoints
	ipv4Range(172, 16, 0, 0, 12), // private use
	ipv4Range(192, 0, 0, 0, 24), // IETF protocol assignments
	ipv4Range(192, 0, 2, 0, 24), // documentation
	ipv4Range(192, 88, 99, 0, 24), // deprecated 6to4 relay anycast
	ipv4Range(192, 168, 0, 0, 16), // private use
	ipv4Range(198, 18, 0, 0, 15), // benchmarking
	ipv4Range(198, 51, 100, 0, 24), // documentation
	ipv4Range(203, 0, 113, 0, 24), // documentation
	ipv4Range(224, 0, 0, 0, 3), // multicast, reserved, limited broadcast
];

/** Globally reachable anycast addresses inside 192.0.0.0/24. */
const PUBLIC_IPV4_EXCEPTIONS = new Set([ip4ToNum(192, 0, 0, 9), ip4ToNum(192, 0, 0, 10)]);

interface Ipv6Range {
	address: number[];
	prefixLength: number;
}

function ipv6Range(address: string, prefixLength: number): Ipv6Range {
	const parsed = parseIpv6(address);
	if (parsed === null) throw new Error(`Invalid IPv6 range: ${address}/${prefixLength}`);
	return { address: parsed, prefixLength };
}

const IPV6_GLOBAL_UNICAST_RANGE = ipv6Range("2000::", 3);
const IPV4_COMPATIBLE_IPV6_RANGE = ipv6Range("::", 96);
const IPV4_EMBEDDED_IPV6_RANGES: Ipv6Range[] = [
	IPV4_COMPATIBLE_IPV6_RANGE,
	ipv6Range("::ffff:0:0", 96),
	ipv6Range("::ffff:0:0:0", 96),
	ipv6Range("64:ff9b::", 96),
];

/** Globally reachable allocations inside the otherwise reserved 2001::/23 block. */
const PUBLIC_IPV6_SPECIAL_RANGES: Ipv6Range[] = [
	ipv6Range("2001:1::1", 128),
	ipv6Range("2001:1::2", 128),
	ipv6Range("2001:1::3", 128),
	ipv6Range("2001:3::", 32),
	ipv6Range("2001:4:112::", 48),
	ipv6Range("2001:20::", 28),
	ipv6Range("2001:30::", 28),
];

/** Non-global allocations inside the ordinary IPv6 global-unicast range. */
const NON_PUBLIC_IPV6_GLOBAL_UNICAST_RANGES: Ipv6Range[] = [
	ipv6Range("2001::", 23),
	ipv6Range("2001:db8::", 32),
	ipv6Range("2002::", 16),
	ipv6Range("3ffe::", 16),
	ipv6Range("3fff::", 20),
];

/** Names that always mean this machine or a cloud metadata service. */
const INTERNAL_HOSTNAMES = new Set([
	"localhost",
	"localhost.localdomain",
	"ip6-localhost",
	"ip6-loopback",
	"metadata.google.internal",
	"metadata.google",
]);

/**
 * Special-use and private-use names: any subdomain of these, and the label
 * itself, is a local or internal name.
 */
const INTERNAL_HOSTNAME_SUFFIXES = ["localhost", "local", "internal"];

/**
 * Wildcard DNS services that publicly resolve arbitrary IPs embedded in the
 * hostname (127.0.0.1.nip.io resolves to 127.0.0.1). Matched as the apex and
 * any subdomain.
 */
const WILDCARD_DNS_SUFFIXES = [
	"nip.io",
	"sslip.io",
	"xip.io",
	"traefik.me",
	"lvh.me",
	"localtest.me",
];

function parseIpv4(ip: string): number | null {
	const parts = ip.split(".");
	if (parts.length !== 4) return null;

	const nums = parts.map((part) => (IPV4_PART_PATTERN.test(part) ? Number(part) : Number.NaN));
	if (nums.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;

	return ip4ToNum(nums[0], nums[1], nums[2], nums[3]);
}

/** Parse an IPv6 literal into its eight 16-bit groups. Returns null for anything else. */
export function parseIpv6(ip: string): number[] | null {
	let address = ip;
	if (address.includes(".")) {
		const separator = address.lastIndexOf(":");
		if (separator === -1) return null;
		const ipv4 = parseIpv4(address.slice(separator + 1));
		if (ipv4 === null) return null;
		address = `${address.slice(0, separator + 1)}${(ipv4 >>> 16).toString(16)}:${(ipv4 & 0xffff).toString(16)}`;
	}
	if (address.includes(":::") || address.split("::").length > 2) return null;

	const [before = "", after = ""] = address.split("::");
	const head = before === "" ? [] : before.split(":");
	const tail = after === "" ? [] : after.split(":");
	const parts = [...head, ...tail];
	if (parts.some((part) => !IPV6_PART_PATTERN.test(part)) || parts.length > 8) return null;
	if (address.includes("::") ? parts.length >= 8 : parts.length !== 8) return null;

	const zeroCount = address.includes("::") ? 8 - parts.length : 0;
	return [...head, ...Array.from<string>({ length: zeroCount }).fill("0"), ...tail].map((part) =>
		Number.parseInt(part, 16),
	);
}

function isIpv6InRange(address: number[], range: Ipv6Range): boolean {
	const completeParts = Math.floor(range.prefixLength / 16);
	for (let i = 0; i < completeParts; i++) {
		if (address[i] !== range.address[i]) return false;
	}

	const remainingBits = range.prefixLength % 16;
	if (remainingBits === 0) return true;
	const mask = (0xffff << (16 - remainingBits)) & 0xffff;
	return (address[completeParts] & mask) === (range.address[completeParts] & mask);
}

function extractEmbeddedIpv4(address: number[]): number | null {
	if (!IPV4_EMBEDDED_IPV6_RANGES.some((range) => isIpv6InRange(address, range))) return null;
	const ipv4 = ((address[6] << 16) | address[7]) >>> 0;
	// The unspecified and loopback addresses retain their native IPv6 meaning.
	if (ipv4 <= 1 && isIpv6InRange(address, IPV4_COMPATIBLE_IPV6_RANGE)) return null;
	return ipv4;
}

/** Convert a hex-form IPv6 address with an embedded IPv4 destination to dotted decimal. */
export function normalizeIPv6MappedToIPv4(ip: string): string | null {
	if (ip.includes(".")) return null;
	const address = parseIpv6(ip);
	if (address === null) return null;
	const ipv4 = extractEmbeddedIpv4(address);
	if (ipv4 === null) return null;
	return `${ipv4 >>> 24}.${(ipv4 >>> 16) & 0xff}.${(ipv4 >>> 8) & 0xff}.${ipv4 & 0xff}`;
}

/** True when a string is a valid IPv4 or IPv6 literal, without brackets. */
export function isIpLiteral(host: string): boolean {
	return parseIpv4(host) !== null || parseIpv6(host) !== null;
}

function isNonPublicIp(ip: string): boolean {
	const parsedIpv4 = parseIpv4(ip);
	const ipv6 = parsedIpv4 === null ? parseIpv6(ip) : null;
	const ipv4 = ipv6 === null ? parsedIpv4 : extractEmbeddedIpv4(ipv6);
	if (ipv4 !== null) {
		if (PUBLIC_IPV4_EXCEPTIONS.has(ipv4)) return false;
		return NON_PUBLIC_IPV4_RANGES.some((range) => ipv4 >= range.start && ipv4 <= range.end);
	}
	if (ipv6 === null) return true;
	if (PUBLIC_IPV6_SPECIAL_RANGES.some((range) => isIpv6InRange(ipv6, range))) return false;
	if (!isIpv6InRange(ipv6, IPV6_GLOBAL_UNICAST_RANGE)) return true;
	return NON_PUBLIC_IPV6_GLOBAL_UNICAST_RANGES.some((range) => isIpv6InRange(ipv6, range));
}

function matchesSuffix(host: string, suffix: string): boolean {
	return host === suffix || host.endsWith(`.${suffix}`);
}

/**
 * How a host relates to the public internet.
 *
 * - `public-address`: an IP literal in a globally reachable range.
 * - `non-public-address`: an IP literal anywhere else, or an unparseable one.
 * - `internal-name`: a name for this machine, a local network, or a metadata service.
 * - `wildcard-dns`: a name under a service that resolves to any embedded address.
 * - `hostname`: any other name. It is public only if every address it resolves to is.
 */
export type HostClass =
	| "public-address"
	| "non-public-address"
	| "internal-name"
	| "wildcard-dns"
	| "hostname";

export function stripTrailingDots(value: string): string {
	let end = value.length;
	while (end > 0 && value.charCodeAt(end - 1) === 46) end--;
	return end === value.length ? value : value.slice(0, end);
}

/**
 * Normalize a hostname the way a URL does: lowercase, IDNA mapping (fullwidth
 * letters), and the shorthand IPv4 forms `127.1`, `0x7f000001` and
 * `2130706433`. Null when it is not a valid URL host.
 */
function canonicalHostname(host: string): string | null {
	let normalized = stripTrailingDots(host.toLowerCase());
	if (normalized.startsWith("[") && normalized.endsWith("]")) normalized = normalized.slice(1, -1);
	if (normalized.includes(":")) return normalized;
	if (normalized === "") return null;
	try {
		return stripTrailingDots(new URL(`http://${normalized}/`).hostname);
	} catch {
		return null;
	}
}

/**
 * Classify a URL hostname or a resolved address. Accepts bracketed IPv6,
 * any letter case, trailing dots, and every form a URL parser accepts.
 */
export function classifyHost(host: string): HostClass {
	const normalized = canonicalHostname(host);
	if (normalized === null) return "non-public-address";

	if (normalized.includes(":") || isIpLiteral(normalized)) {
		return isNonPublicIp(normalized) ? "non-public-address" : "public-address";
	}
	if (INTERNAL_HOSTNAMES.has(normalized)) return "internal-name";
	if (INTERNAL_HOSTNAME_SUFFIXES.some((suffix) => matchesSuffix(normalized, suffix))) {
		return "internal-name";
	}
	if (WILDCARD_DNS_SUFFIXES.some((suffix) => matchesSuffix(normalized, suffix))) {
		return "wildcard-dns";
	}
	return "hostname";
}

/** A name or address for this machine: `localhost`, `*.localhost`, 127.0.0.0/8, or `::1`. */
export function isLoopbackHost(host: string): boolean {
	const normalized = canonicalHostname(host);
	if (normalized === null) return false;
	if (matchesSuffix(normalized, "localhost")) return true;
	const ipv4 = parseIpv4(normalized);
	if (ipv4 !== null) return ipv4 >>> 24 === 127;
	const ipv6 = parseIpv6(normalized);
	return ipv6 !== null && ipv6.slice(0, 7).every((part) => part === 0) && ipv6[7] === 1;
}
