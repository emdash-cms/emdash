const TRAILING_SLASHES = /\/+$/;

/**
 * Normalize a WordPress site URL for the lifetime of one import page.
 * Query strings and fragments are request-specific; the origin and path
 * identify the site whose grants may be used together.
 */
export function normalizeImportSiteUrl(siteUrl: string): string | undefined {
	try {
		const url = new URL(siteUrl);
		if (url.protocol !== "https:" && url.protocol !== "http:") return undefined;
		return `${url.origin}${url.pathname.replace(TRAILING_SLASHES, "")}`;
	} catch {
		return undefined;
	}
}

/**
 * Keeps media rewrite grants available while importing split WXR files.
 * This is intentionally an in-memory store: grants must not survive closing
 * the page, and grants from different WordPress sites must not mix.
 */
export class MediaImportGrantStore {
	private readonly grantsBySite = new Map<string, Set<string>>();

	add(siteUrl: string, grants: readonly string[] | undefined): string[] {
		const site = normalizeImportSiteUrl(siteUrl);
		if (!site) return [...new Set(grants ?? [])];
		let siteGrants = this.grantsBySite.get(site);
		if (!siteGrants) {
			siteGrants = new Set<string>();
			this.grantsBySite.set(site, siteGrants);
		}
		for (const grant of grants ?? []) siteGrants.add(grant);
		return [...siteGrants];
	}

	replace(siteUrl: string, grants: readonly string[] | undefined): string[] {
		const site = normalizeImportSiteUrl(siteUrl);
		if (!site) return [...new Set(grants ?? [])];
		const siteGrants = new Set(grants ?? []);
		this.grantsBySite.set(site, siteGrants);
		return [...siteGrants];
	}

	replaceConsumed(
		siteUrl: string,
		consumed: readonly string[],
		replacements: readonly string[],
	): string[] | undefined {
		const site = normalizeImportSiteUrl(siteUrl);
		if (!site) return undefined;
		const siteGrants = this.grantsBySite.get(site) ?? new Set<string>();
		for (const token of consumed) siteGrants.delete(token);
		for (const token of replacements) siteGrants.add(token);
		this.grantsBySite.set(site, siteGrants);
		return [...siteGrants];
	}

	get(siteUrl: string): string[] {
		const site = normalizeImportSiteUrl(siteUrl);
		return site ? [...(this.grantsBySite.get(site) ?? [])] : [];
	}
}
