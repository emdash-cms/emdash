import { resolveTimeZone } from "./recent-posts.js";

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
 * returns `publishedAt` as a `Date`. Months and years are those of `timezone`,
 * or of UTC when it is unset or unrecognized.
 */
export function groupEntriesByPublishedAt(
	entries: Array<{ data: { publishedAt?: unknown } }>,
	options: { type?: ArchiveGroupType; limit?: number; timezone?: string } = {},
): ArchiveGroup[] {
	const type = options.type ?? "monthly";
	const limit = options.limit ?? 12;
	const timeZone = resolveTimeZone(options.timezone);
	const monthAndYear = new Intl.DateTimeFormat("en-US", {
		year: "numeric",
		month: "2-digit",
		timeZone,
	});
	const archives = new Map<string, { date: Date; year: string; count: number; url: string }>();

	for (const entry of entries) {
		const date = toPublishedDate(entry.data.publishedAt);
		if (!date) continue;

		const [month, year] = monthAndYear.format(date).split("/");
		const key = type === "yearly" ? year : `${year}/${month}`;

		const existing = archives.get(key);
		if (existing) {
			existing.count++;
		} else {
			archives.set(key, { date, year, count: 1, url: `/archives/${key}` });
		}
	}

	return [...archives.values()].slice(0, limit).map(({ date, year, count, url }) => ({
		label:
			type === "yearly"
				? year
				: date.toLocaleDateString("en-US", { year: "numeric", month: "long", timeZone }),
		count,
		url,
	}));
}
