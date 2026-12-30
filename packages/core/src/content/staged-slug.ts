/** Undefined preserves the live slug; null stages its removal. */
export function readStagedSlug(
	data: Record<string, unknown> | null | undefined,
): string | null | undefined {
	const stagedSlug = data?._slug;
	return typeof stagedSlug === "string" || stagedSlug === null ? stagedSlug : undefined;
}
