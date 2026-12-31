import { afterEach, describe, expect, it, vi } from "vitest";

import { groupEntriesByPublishedAt } from "../../../src/widgets/archives.js";

function entry(publishedAt: unknown) {
	return { data: { publishedAt } };
}

describe("groupEntriesByPublishedAt", () => {
	afterEach(() => vi.restoreAllMocks());

	it("formats each displayed month once while counting all entries in that month", () => {
		const format = vi.spyOn(Date.prototype, "toLocaleDateString");
		const entries = Array.from({ length: 100 }, () => entry(new Date("2026-03-15T12:00:00.000Z")));
		entries.push(
			entry(new Date("2026-02-01T12:00:00.000Z")),
			entry(new Date("2026-03-20T12:00:00.000Z")),
		);

		expect(groupEntriesByPublishedAt(entries, { limit: 1 })).toEqual([
			{ label: "March 2026", count: 101, url: "/archives/2026/03" },
		]);
		expect(format).toHaveBeenCalledTimes(1);
	});

	it("does not format month labels when no groups are displayed", () => {
		const format = vi.spyOn(Date.prototype, "toLocaleDateString");
		expect(
			groupEntriesByPublishedAt([entry(new Date("2026-03-15T12:00:00.000Z"))], { limit: 0 }),
		).toEqual([]);
		expect(format).not.toHaveBeenCalled();
	});

	it("groups Date publishedAt values by month instead of skipping them", () => {
		const groups = groupEntriesByPublishedAt(
			[
				entry(new Date("2026-03-15T12:00:00.000Z")),
				entry(new Date("2026-03-20T12:00:00.000Z")),
				entry(new Date("2026-02-01T12:00:00.000Z")),
			],
			{ type: "monthly" },
		);

		expect(groups).toEqual([
			{
				label: "March 2026",
				count: 2,
				url: "/archives/2026/03",
			},
			{
				label: "February 2026",
				count: 1,
				url: "/archives/2026/02",
			},
		]);
	});

	it("still accepts ISO date strings", () => {
		const groups = groupEntriesByPublishedAt([entry("2026-07-04T12:00:00.000Z")], {
			type: "monthly",
		});

		expect(groups).toHaveLength(1);
		expect(groups[0]?.count).toBe(1);
		expect(groups[0]?.url).toMatch(/^\/archives\/\d{4}\/\d{2}$/);
	});

	it("groups by year when type is yearly", () => {
		const groups = groupEntriesByPublishedAt(
			[
				entry(new Date("2026-07-01T12:00:00.000Z")),
				entry(new Date("2026-01-01T12:00:00.000Z")),
				entry(new Date("2025-12-01T12:00:00.000Z")),
			],
			{ type: "yearly" },
		);

		expect(groups).toEqual([
			{ label: "2026", count: 2, url: "/archives/2026" },
			{ label: "2025", count: 1, url: "/archives/2025" },
		]);
	});

	it("skips missing and invalid publishedAt values", () => {
		const groups = groupEntriesByPublishedAt(
			[
				entry(null),
				entry(undefined),
				entry(""),
				entry("not-a-date"),
				entry(new Date(Number.NaN)),
				entry(new Date("2026-05-01T12:00:00.000Z")),
			],
			{ type: "monthly" },
		);

		expect(groups).toEqual([
			{
				label: "May 2026",
				count: 1,
				url: "/archives/2026/05",
			},
		]);
	});

	it("respects the limit", () => {
		const groups = groupEntriesByPublishedAt(
			[
				entry(new Date("2026-01-01T12:00:00.000Z")),
				entry(new Date("2026-02-01T12:00:00.000Z")),
				entry(new Date("2026-03-01T12:00:00.000Z")),
			],
			{ type: "monthly", limit: 2 },
		);

		expect(groups).toHaveLength(2);
		expect(groups.map((group) => group.url)).toEqual(["/archives/2026/01", "/archives/2026/02"]);
	});

	describe("in the site's timezone", () => {
		const newYearInKolkata = entry(new Date("2025-12-31T19:00:00.000Z"));

		it("groups a post by the month it was published in that timezone", () => {
			expect(groupEntriesByPublishedAt([newYearInKolkata], { timezone: "Asia/Kolkata" })).toEqual([
				{ label: "January 2026", count: 1, url: "/archives/2026/01" },
			]);
			expect(
				groupEntriesByPublishedAt([entry("2026-03-01T03:00:00.000Z")], {
					timezone: "America/New_York",
				}),
			).toEqual([{ label: "February 2026", count: 1, url: "/archives/2026/02" }]);
		});

		it("groups a post by the year it was published in that timezone", () => {
			expect(
				groupEntriesByPublishedAt([newYearInKolkata], {
					type: "yearly",
					timezone: "Asia/Kolkata",
				}),
			).toEqual([{ label: "2026", count: 1, url: "/archives/2026" }]);
		});

		it.each([undefined, "", "Not/AZone"])("uses UTC when the timezone is %j", (timezone) => {
			expect(groupEntriesByPublishedAt([newYearInKolkata], { timezone })).toEqual([
				{ label: "December 2025", count: 1, url: "/archives/2025/12" },
			]);
		});

		it.each(["Pacific/Kiritimati", "Pacific/Honolulu"])(
			"does not depend on a server running in %s",
			(serverTimezone) => {
				vi.stubEnv("TZ", serverTimezone);
				try {
					expect(
						groupEntriesByPublishedAt(
							[entry("2026-02-01T00:30:00.000Z"), entry("2026-01-31T23:30:00.000Z")],
							{ timezone: "Europe/London" },
						),
					).toEqual([
						{ label: "February 2026", count: 1, url: "/archives/2026/02" },
						{ label: "January 2026", count: 1, url: "/archives/2026/01" },
					]);
				} finally {
					vi.unstubAllEnvs();
				}
			},
		);
	});
});
