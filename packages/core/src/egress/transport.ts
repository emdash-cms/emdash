/**
 * Transports carry one outbound HTTP exchange for `hostFetch`. They never
 * follow redirects and never resolve a name the caller has already resolved.
 */

export interface HostTransportRequest {
	url: URL;
	method?: string;
	headers?: HeadersInit;
	body?: BodyInit | null;
	/**
	 * Addresses the connection may use. Empty when the policy does not
	 * restrict addresses, as for an operator-configured origin.
	 */
	allowedAddresses: readonly string[];
	/** Aborts the connection and the response body. */
	signal?: AbortSignal;
	maxResponseBytes: number;
}

export interface HostTransportResult {
	response: Response;
	/** The peer address, or null when the runtime does not report it. */
	connectedAddress: string | null;
}

export interface HostTransport {
	fetch(input: HostTransportRequest): Promise<HostTransportResult>;
}

/**
 * A transport over the runtime's Fetch API. On Cloudflare Workers this is the
 * only way out: the platform resolves the hostname itself and does not report
 * the connected address, so the host can check the DNS answer and each
 * redirect target but cannot bind the connection to the checked address.
 */
export function createFetchHostTransport(
	fetchImpl?: typeof globalThis.fetch,
	options: { passUrlObject?: boolean } = {},
): HostTransport {
	return {
		async fetch(input) {
			const runtimeFetch = fetchImpl ?? globalThis.fetch;
			const response = await runtimeFetch(options.passUrlObject ? input.url : input.url.href, {
				method: input.method,
				headers: input.headers,
				body: input.body,
				redirect: "manual",
				signal: input.signal,
			});
			return { response, connectedAddress: null };
		},
	};
}

export function isCloudflareWorkersRuntime(): boolean {
	return (
		typeof navigator !== "undefined" &&
		typeof navigator.userAgent === "string" &&
		navigator.userAgent.includes("Cloudflare-Workers")
	);
}

const DEFAULT_TRANSPORT = Symbol.for("emdash.egress.defaultTransport");
const RUNTIME_TRANSPORT = Symbol.for("emdash.egress.runtimeTransport");

interface TransportGlobal {
	[DEFAULT_TRANSPORT]?: HostTransport | null;
	[RUNTIME_TRANSPORT]?: Promise<HostTransport>;
}

function transportState(): TransportGlobal {
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Symbol.for state must survive duplicated SSR module chunks.
	return globalThis as TransportGlobal;
}

/**
 * Replace the transport used for requests whose policy restricts addresses.
 * Returns the previous override. Pass null to use the runtime's transport.
 */
export function setDefaultHostTransport(transport: HostTransport | null): HostTransport | null {
	const state = transportState();
	const previous = state[DEFAULT_TRANSPORT] ?? null;
	state[DEFAULT_TRANSPORT] = transport;
	return previous;
}

/**
 * The transport for address-restricted requests: an override if one is set,
 * otherwise the pinned Node.js transport, or the Fetch API on Workers.
 */
export async function getDefaultHostTransport(): Promise<HostTransport> {
	const state = transportState();
	const override = state[DEFAULT_TRANSPORT];
	if (override) return override;
	if (isCloudflareWorkersRuntime()) return createFetchHostTransport();
	state[RUNTIME_TRANSPORT] ??= import("./node-transport.js").then(({ createNodeHostTransport }) =>
		createNodeHostTransport(),
	);
	return state[RUNTIME_TRANSPORT];
}
