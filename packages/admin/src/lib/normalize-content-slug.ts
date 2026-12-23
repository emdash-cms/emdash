const WHITESPACE_PATTERN = /\s/u;
const SEPARATOR_PATTERN = /[\s-]+/gu;
const EDGE_HYPHENS_PATTERN = /^-+|-+$/g;

export function normalizeContentSlug(value: string): string {
	return value
		.trim()
		.replace(/^\/+|\/+$/g, "")
		.split("/")
		.flatMap((segment) => {
			if (!WHITESPACE_PATTERN.test(segment)) return [segment];
			const normalized = segment
				.trim()
				.replace(SEPARATOR_PATTERN, "-")
				.replace(EDGE_HYPHENS_PATTERN, "");
			return normalized ? [normalized] : [];
		})
		.join("/");
}
