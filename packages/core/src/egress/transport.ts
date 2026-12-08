/**
 * Transports carry one outbound HTTP exchange for `hostFetch`. They never
 * follow redirects and never resolve a name the caller has already resolved.
 */

/** Request options a transport passes to the Fetch API unchanged, such as Workers' `cf`. */
export type FetchPassthroughInit = Omit<
	RequestInit,
	"method" | "headers" | "body" | "redirect" | "signal" | "window"
>;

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
	/**
	 * Response body cap. A transport that can stop reading early does; `hostFetch`
	 * enforces it on every response either way.
	 */
	maxResponseBytes: number;
	/** Used by the Fetch API transport; the Node.js transport has no use for them. */
	init?: FetchPassthroughInit;
}

export interface HostTransportResult {
	response: Response;
	/** The socket's peer address, or null when the runtime does not report it. */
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
				...input.init,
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

const PROXY_ENV_NAMES = ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy"];
const UNDICI_GLOBAL_DISPATCHER = Symbol.for("undici.globalDispatcher.1");

function readEnv(name: string): string | undefined {
	return typeof process === "undefined" ? undefined : process.env?.[name];
}

/**
 * Whether Node.js's global `fetch` sends requests through a forward proxy.
 * `fetch` uses undici's global dispatcher: a default `Agent` connects
 * directly, Node.js installs an `EnvHttpProxyAgent` for `NODE_USE_ENV_PROXY=1`
 * or `--use-env-proxy`, and an application can install its own with
 * `setGlobalDispatcher`.
 */
export function isOutboundProxyConfigured(): boolean {
	if (isCloudflareWorkersRuntime()) return false;
	const dispatcher: unknown = Reflect.get(globalThis, UNDICI_GLOBAL_DISPATCHER);
	if (typeof dispatcher !== "object" || dispatcher === null) return false;
	const name: unknown = dispatcher.constructor?.name;
	if (name === "Agent") return false;
	if (name === "EnvHttpProxyAgent") return PROXY_ENV_NAMES.some((env) => Boolean(readEnv(env)));
	return true;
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
 * For tests only; import it from `emdash/internal/egress/testing`.
 */
export function setDefaultHostTransport(transport: HostTransport | null): HostTransport | null {
	const state = transportState();
	const previous = state[DEFAULT_TRANSPORT] ?? null;
	state[DEFAULT_TRANSPORT] = transport;
	return previous;
}

export function hasDefaultHostTransportOverride(): boolean {
	return Boolean(transportState()[DEFAULT_TRANSPORT]);
}

const fetchTransport = createFetchHostTransport();

/**
 * The transport for address-restricted requests: an override if one is set;
 * the Fetch API on Workers or when Node.js is configured to use a proxy;
 * otherwise the pinned Node.js transport.
 */
export async function getDefaultHostTransport(): Promise<HostTransport> {
	const state = transportState();
	const override = state[DEFAULT_TRANSPORT];
	if (override) return override;
	if (isCloudflareWorkersRuntime() || isOutboundProxyConfigured()) return fetchTransport;
	state[RUNTIME_TRANSPORT] ??= import("./node-transport.js").then(({ createNodeHostTransport }) =>
		createNodeHostTransport(),
	);
	return state[RUNTIME_TRANSPORT];
}
