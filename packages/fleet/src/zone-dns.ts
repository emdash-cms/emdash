import { promises as dns } from "node:dns";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP, type LookupFunction } from "node:net";
import { Readable } from "node:stream";

import { LOOPBACK_HOSTS } from "./site-http.js";

const DNS_TIMEOUT_MS = 3_000;

/** The DNS lookups `resolveAtZone` makes. */
export interface ZoneDns {
	/** The NS records of `name`, from this machine's resolver. */
	resolveNs(name: string): Promise<string[]>;
	/** The addresses of a nameserver, from this machine's resolver. */
	lookup(name: string): Promise<string[]>;
	/** The addresses of `hostname`, asked of `servers` only. */
	resolveAt(servers: string[], hostname: string): Promise<string[]>;
}

const systemDns: ZoneDns = {
	resolveNs: (name) => dns.resolveNs(name),
	async lookup(name) {
		const entries = await dns.lookup(name, { all: true });
		return entries.toSorted((a, b) => a.family - b.family).map((entry) => entry.address);
	},
	async resolveAt(servers, hostname) {
		const resolver = new dns.Resolver({ timeout: DNS_TIMEOUT_MS, tries: 2 });
		resolver.setServers(servers);
		const v4 = await resolver.resolve4(hostname).catch(() => []);
		return v4.length > 0 ? v4 : resolver.resolve6(hostname).catch(() => []);
	},
};

/**
 * An address of `hostname` from the nameservers of its zone: the hostname
 * itself or the closest name above it that has NS records. `undefined` when
 * no zone is found or its nameservers have no address for the hostname.
 */
export async function resolveAtZone(
	hostname: string,
	zoneDns: ZoneDns = systemDns,
): Promise<string | undefined> {
	const labels = hostname.split(".");
	for (let start = 0; start < labels.length - 1; start++) {
		// oxlint-disable-next-line no-await-in-loop -- the closest zone wins, so names are asked in order
		const nameservers = await zoneDns.resolveNs(labels.slice(start).join(".")).catch(() => []);
		if (nameservers.length === 0) continue;
		const servers = await Promise.all(
			nameservers.map((name) => zoneDns.lookup(name).catch(() => [])),
		);
		if (servers.flat().length === 0) return undefined;
		const addresses = await zoneDns.resolveAt(servers.flat(), hostname).catch(() => []);
		return addresses[0];
	}
	return undefined;
}

/**
 * A `fetch` that connects to `address` instead of looking the URL's hostname
 * up, and still checks the certificate against that hostname. It sends no
 * body, follows no redirect, and its response carries no headers. A request
 * with headers goes out over HTTPS only, or to this machine.
 */
export function fetchThrough(address: string): typeof globalThis.fetch {
	const family = isIP(address);
	const lookup: LookupFunction = (_hostname, options, callback) => {
		if (options.all) callback(null, [{ address, family }]);
		else callback(null, address, family);
	};
	return (input, init) =>
		new Promise<Response>((resolve, reject) => {
			const url = new URL(input instanceof Request ? input.url : input);
			const headers = Object.fromEntries(new Headers(init?.headers));
			const plain = url.protocol === "http:";
			if (plain && !LOOPBACK_HOSTS.has(url.hostname) && Object.keys(headers).length > 0) {
				reject(new TypeError(`${url.origin} isn't an https address, so no header is sent to it`));
				return;
			}
			const signal = init?.signal ?? undefined;
			const send = plain ? httpRequest : httpsRequest;
			const request = send(
				url,
				{
					method: init?.method ?? "GET",
					headers,
					signal,
					lookup,
				},
				(response) => {
					const status = response.statusCode ?? 0;
					if (status < 200 || status > 599) {
						response.destroy();
						reject(
							new TypeError("fetch failed", {
								cause: new RangeError(`the server answered with status ${status}`),
							}),
						);
						return;
					}
					const empty = status === 204 || status === 205 || status === 304;
					if (empty) response.resume();
					resolve(
						new Response(
							// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Node's web stream type differs from the DOM one only in name
							empty ? null : (Readable.toWeb(response) as ReadableStream<Uint8Array>),
							{ status },
						),
					);
				},
			);
			request.on("error", (error) => {
				reject(signal?.aborted ? signal.reason : new TypeError("fetch failed", { cause: error }));
			});
			request.end();
		});
}

/** A `fetch` that reaches `hostname` through its zone's nameservers, or `undefined` when they don't know it. */
export async function fetchThroughZone(
	hostname: string,
): Promise<typeof globalThis.fetch | undefined> {
	const address = await resolveAtZone(hostname);
	return address ? fetchThrough(address) : undefined;
}

function notFound(error: unknown): boolean {
	return (
		error instanceof Error &&
		error.cause instanceof Error &&
		"code" in error.cause &&
		error.cause.code === "ENOTFOUND"
	);
}

/** `fetch`, and whether it had to reach the hostname through the zone's nameservers. */
export interface ZoneFallback {
	fetch: typeof globalThis.fetch;
	readonly used: boolean;
}

/**
 * `fetch`, except that a hostname this machine's resolver doesn't know is
 * reached through its zone's nameservers. Right after a custom domain is
 * attached, the resolver can hold the answer that its hostname doesn't exist,
 * from an earlier lookup or from the first request after attaching, and keeps
 * it until the cache entry expires, which can take as long as the zone's
 * negative caching time.
 */
export function withZoneFallback(
	fetch: typeof globalThis.fetch,
	throughZone: (hostname: string) => Promise<typeof globalThis.fetch | undefined>,
): ZoneFallback {
	let zoneFetch: typeof globalThis.fetch | undefined;
	const fallback = {
		used: false,
		fetch: async (input: string | URL | Request, init?: RequestInit) => {
			if (zoneFetch) return zoneFetch(input, init);
			try {
				return await fetch(input, init);
			} catch (error) {
				if (!notFound(error)) throw error;
				const url = new URL(input instanceof Request ? input.url : input);
				zoneFetch = await throughZone(url.hostname).catch(() => undefined);
				if (!zoneFetch) throw error;
				fallback.used = true;
				return zoneFetch(input, init);
			}
		},
	};
	return fallback;
}
