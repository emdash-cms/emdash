const TRAILING_SLASHES_RE = /\/+$/;
const GITHUB_REPOSITORY_RE = /^https:\/\/github\.com\/[^/]+\/[^/]+$/;

/** Compare safe repository URLs, ignoring owner/name casing only on github.com. */
export function repositoryUrlsMatch(left: string, right: string): boolean {
	const leftRepository = canonicalizeRepositoryUrl(left);
	const rightRepository = canonicalizeRepositoryUrl(right);
	if (!leftRepository || !rightRepository) return false;
	return repositoryIdentity(leftRepository) === repositoryIdentity(rightRepository);
}

function repositoryIdentity(repository: string): string {
	return GITHUB_REPOSITORY_RE.test(repository) ? repository.toLowerCase() : repository;
}

/** Canonicalize a signed source repository URL, or return null when it is unsafe. */
export function canonicalizeRepositoryUrl(value: string): string | null {
	try {
		const url = new URL(value);
		if (
			url.protocol !== "https:" ||
			url.username ||
			url.password ||
			url.search ||
			url.hash ||
			url.port
		) {
			return null;
		}
		let path = url.pathname;
		if (path !== "/") path = path.replace(TRAILING_SLASHES_RE, "") || "/";
		return `https://${url.hostname.toLowerCase()}${path}`;
	} catch {
		return null;
	}
}
