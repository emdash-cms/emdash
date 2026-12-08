/**
 * Browser side of EmDash's auth cookies. On HTTPS they are named with the
 * `__Host-` prefix and use `Path=/`; over HTTP they keep the unprefixed name
 * and their own path. Reads try both names, because the server decides from
 * its public origin and can see HTTP behind a proxy that browsers reach over
 * HTTPS.
 */

const HOST_PREFIX = "__Host-";

export function readAuthCookie(name: string): string | undefined {
	const rows = document.cookie.split("; ");
	for (const candidate of [HOST_PREFIX + name, name]) {
		const row = rows.find((r) => r.startsWith(`${candidate}=`));
		if (row) return row.slice(candidate.length + 1);
	}
	return undefined;
}

export function writeAuthCookie(
	name: string,
	value: string,
	options: { unprefixedPath: string; maxAge: number; sameSite: "Lax" | "Strict" },
): void {
	const attributes = `Max-Age=${options.maxAge}; SameSite=${options.sameSite}`;
	document.cookie =
		window.location.protocol === "https:"
			? `${HOST_PREFIX}${name}=${value}; Path=/; ${attributes}; Secure`
			: `${name}=${value}; Path=${options.unprefixedPath}; ${attributes}`;
}

export function clearAuthCookie(name: string, unprefixedPath: string): void {
	if (window.location.protocol === "https:") {
		document.cookie = `${HOST_PREFIX}${name}=; Path=/; Max-Age=0; Secure`;
	}
	document.cookie = `${name}=; Path=${unprefixedPath}; Max-Age=0`;
}
