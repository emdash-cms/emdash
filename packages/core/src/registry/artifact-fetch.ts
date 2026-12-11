import { configuredOrigin, hostFetch, PUBLIC_HOSTS } from "../egress/host-fetch.js";
// oxlint-disable-next-line no-restricted-imports -- registry transports for Workers and tests
import { createNodeHostTransport, type NodeRequestFunction } from "../egress/node-transport.js";
// oxlint-disable-next-line no-restricted-imports -- registry transports for Workers and tests
import { createFetchHostTransport } from "../egress/transport.js";
import {
	isCloudflareWorkersRuntime,
	type HostTransport,
	type HostTransportRequest,
} from "../egress/transport.js";
import { resolveAndValidateExternalUrlTarget, SsrfError } from "../egress/validate.js";

const TRAILING_DOT = /\.+$/;
const LOCALHOST_HOSTNAMES = new Set([
	"localhost",
	"localhost.localdomain",
	"ip6-localhost",
	"ip6-loopback",
]);
const LABEL = "Registry artifact";

export type RegistryArtifactTransportInput = HostTransportRequest;
export type RegistryArtifactTransport = HostTransport;
export type RegistryArtifactNodeRequest = NodeRequestFunction;

export interface RegistryArtifactFetchOptions {
	signal: AbortSignal;
	maxResponseBytes: number;
}

let defaultTransport: RegistryArtifactTransport | null = null;

export function setDefaultRegistryArtifactTransport(
	transport: RegistryArtifactTransport | null,
): RegistryArtifactTransport | null {
	const previous = defaultTransport;
	defaultTransport = transport;
	return previous;
}

function isLocalhostHostname(hostname: string): boolean {
	const normalized = hostname.toLowerCase().replace(TRAILING_DOT, "");
	return (
		LOCALHOST_HOSTNAMES.has(normalized) ||
		normalized.endsWith(".localhost") ||
		normalized === "127.0.0.1" ||
		normalized === "::1" ||
		normalized === "[::1]" ||
		normalized.startsWith("::ffff:127.") ||
		normalized.startsWith("::ffff:7f00:")
	);
}

/** Apply the artifact URL rules. Plain http is allowed only for localhost in dev. */
function checkArtifactUrl(urlString: string): { url: URL; localhost: boolean } {
	let url: URL;
	try {
		url = new URL(urlString);
	} catch {
		throw new Error(`Invalid artifact URL: ${urlString}`);
	}
	if (url.protocol !== "https:" && url.protocol !== "http:") {
		throw new Error(`Artifact URL protocol not allowed: ${url.protocol}`);
	}
	if (url.username || url.password) {
		throw new Error("Artifact URL must not contain embedded credentials");
	}

	const rawHostname = url.hostname.toLowerCase().replace(TRAILING_DOT, "");
	const hostname = stripIpv6Brackets(rawHostname);
	const localhost = isLocalhostHostname(hostname);

	if (!import.meta.env.DEV) {
		if (url.protocol === "http:") {
			throw new Error("Artifact URL must use https");
		}
		if (localhost) {
			throw new Error(`Artifact URL points to localhost: ${hostname}`);
		}
	} else if (url.protocol === "http:" && !localhost) {
		throw new Error("Artifact URL must use https (http allowed only for localhost in dev)");
	}
	return { url, localhost };
}

function rejected(error: unknown): unknown {
	return error instanceof SsrfError
		? new Error(`Artifact URL rejected: ${error.message}`, { cause: error })
		: error;
}

export async function assertSafeArtifactUrl(urlString: string): Promise<URL> {
	const { url, localhost } = checkArtifactUrl(urlString);
	if (localhost) return url;
	try {
		return (await resolveAndValidateExternalUrlTarget(url)).url;
	} catch (error) {
		throw rejected(error);
	}
}

/**
 * Fetch one registry artifact URL without following redirects; the caller
 * validates each hop by calling again.
 */
export async function fetchRegistryArtifactUrl(
	urlString: string,
	options: RegistryArtifactFetchOptions,
): Promise<Response> {
	if (!Number.isSafeInteger(options.maxResponseBytes) || options.maxResponseBytes < 0) {
		throw new TypeError("Registry artifact response limit is invalid");
	}
	const { url, localhost } = checkArtifactUrl(urlString);
	try {
		return await hostFetch(url, localhost ? configuredOrigin(url) : PUBLIC_HOSTS, {
			redirect: "manual",
			signal: options.signal,
			maxResponseBytes: options.maxResponseBytes,
			headers: { "Accept-Encoding": "identity" },
			label: LABEL,
			transport:
				defaultTransport ??
				(isCloudflareWorkersRuntime() ? createWorkersRegistryArtifactTransport() : undefined),
		});
	} catch (error) {
		throw rejected(error);
	}
}

export function createWorkersRegistryArtifactTransport(
	workerFetch?: typeof globalThis.fetch,
): RegistryArtifactTransport {
	return createFetchHostTransport(workerFetch, { passUrlObject: true });
}

export async function createNodeRegistryArtifactTransport(
	nodeRequest?: RegistryArtifactNodeRequest,
): Promise<RegistryArtifactTransport> {
	return createNodeHostTransport({ request: nodeRequest, label: LABEL });
}

function stripIpv6Brackets(hostname: string): string {
	return hostname.startsWith("[") && hostname.endsWith("]") ? hostname.slice(1, -1) : hostname;
}
