import { EmDashValidationError } from "../database/repositories/types.js";

const UNSAFE_SEGMENT_CHARACTER = /[/\\?#\s\p{Cc}]/u;

export function assertPublishSlug(slug: string | null | undefined): void {
	if (!slug?.trim()) {
		throw new EmDashValidationError("Cannot publish routable content without a slug");
	}
	if (slug === "." || slug === ".." || UNSAFE_SEGMENT_CHARACTER.test(slug)) {
		throw new EmDashValidationError(
			"Cannot publish routable content: slug must be a single URL segment without whitespace, slashes, backslashes, control characters, '?' or '#', and cannot be '.' or '..'",
		);
	}
}
