const TRAILING_SLASH_RE = /\/$/;

/**
 * `pathname` without Astro's base, for comparing with base-free route paths
 * such as `/_emdash/api`. Astro also serves routes without the base, so a
 * pathname that does not start with it is returned unchanged.
 *
 * Astro serves a base such as `/über` at its percent-encoded form, so the base
 * is compared with the decoded leading segments. The rest of the pathname
 * keeps its original encoding.
 */
export function stripBasePath(pathname: string): string {
	// Code that Vite leaves external loads this module natively, where
	// `import.meta.env` is undefined.
	const base = (import.meta.env?.BASE_URL ?? "/").replace(TRAILING_SLASH_RE, "");
	if (!base) return pathname;
	if (pathname.startsWith(`${base}/`)) return pathname.slice(base.length);

	const baseSegments = base.slice(1).split("/");
	const segments = pathname.slice(1).split("/");
	if (!pathname.startsWith("/") || segments.length <= baseSegments.length) return pathname;
	for (const [index, baseSegment] of baseSegments.entries()) {
		const segment = decodePathSegment(segments[index] ?? "");
		if (segment === undefined || segment !== (decodePathSegment(baseSegment) ?? baseSegment)) {
			return pathname;
		}
	}
	return `/${segments.slice(baseSegments.length).join("/")}`;
}

function decodePathSegment(segment: string): string | undefined {
	try {
		return decodeURIComponent(segment);
	} catch {
		return undefined;
	}
}
