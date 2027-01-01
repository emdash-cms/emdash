export type ArchiveGroupType = "monthly" | "yearly";

export interface ArchiveGroup {
	label: string;
	count: number;
	url: string;
}

function toPublishedDate(value: unknown): Date | null {
	if (value instanceof Date) {
		return Number.isNaN(value.getTime()) ? null : value;
	}
	if (typeof value === "string" || typeof value === "number") {
		const date = new Date(value);
		return Number.isNaN(date.getTime()) ? null : date;
	}
	return null;
}

/**
 * Group collection entries by published date for the Archives widget.
 *
 * Accepts `Date` objects, ISO strings, and numeric timestamps; `getEmDashCollection()`
 * returns `publishedAt` as a `Date`.
 */
export function groupEntriesByPublishedAt(
	entries: Array<{ data: { publishedAt?: unknown } }>,
	options: { type?: ArchiveGroupType; limit?: number } = {},
): ArchiveGroup[] {
	return groupPublishedDates(
		entries.map((entry) => entry.data.publishedAt),
		options,
	);
}

export function groupPublishedDates(
	dates: readonly unknown[],
	options: { type?: ArchiveGroupType; limit?: number } = {},
): ArchiveGroup[] {
	const limit = options.limit ?? 12;
	if (limit === 0) return [];
	const archives = new Map<number, { date: Date; count: number }>();
	const yearly = options.type === "yearly";

	for (const value of dates) {
		const date = toPublishedDate(value);
		if (!date) continue;

		const year = date.getFullYear();
		const key = yearly ? year : year * 12 + date.getMonth();
		const existing = archives.get(key);
		if (existing) {
			existing.count++;
		} else if (limit < 0 || archives.size < limit) {
			// A later entry can still belong to a visible group.
			archives.set(key, { date, count: 1 });
		}
	}

	return [...archives.values()].slice(0, limit).map(({ date, count }) => {
		const year = date.getFullYear();
		if (yearly) return { label: String(year), count, url: `/archives/${year}` };
		const month = date.getMonth() + 1;
		return {
			label: date.toLocaleDateString("en-US", { year: "numeric", month: "long" }),
			count,
			url: `/archives/${year}/${month.toString().padStart(2, "0")}`,
		};
	});
}
