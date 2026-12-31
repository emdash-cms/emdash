/** Hosts on this machine: plain HTTP to one of them stays on it, unless a proxy setting covers the host. */
export const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * Whether the config takes the origin for a site: https, or http to one of
 * `LOOPBACK_HOSTS`. A name that ends in `.localhost` isn't one, because the
 * system's resolver may ask DNS for it. Nor is another loopback address,
 * because a `NO_PROXY` for this machine often leaves it out.
 */
export function isSecureOrigin(origin: URL): boolean {
	return origin.protocol === "https:" || LOOPBACK_HOSTS.has(origin.hostname);
}
