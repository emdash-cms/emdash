import { afterEach, describe, expect, it, vi } from "vitest";

import { groupEntriesByPublishedAt, groupPublishedDates } from "../../../src/widgets/archives.js";

function entry(publishedAt: unknown) {
	return { data: { publishedAt } };
}

describe("groupEntriesByPublishedAt", () => {
	afterEach(() => vi.restoreAllMocks());

	it("formats each displayed month once while counting all entries in that month", () => {
		const format = vi.spyOn(Date.prototype, "toLocaleDateString");
		const entries = Array.from({ length: 100 }, () => entry(new Date(2026, 2, 15)));
		entries.push(entry(new Date(2026, 1, 1)), entry(new Date(2026, 2, 20)));

		expect(groupEntriesByPublishedAt(entries, { limit: 1 })).toEqual([
			{ label: "March 2026", count: 101, url: "/archives/2026/03" },
		]);
		expect(format).toHaveBeenCalledTimes(1);
	});

	it("does not format month labels when no groups are displayed", () => {
		const format = vi.spyOn(Date.prototype, "toLocaleDateString");
		expect(groupEntriesByPublishedAt([entry(new Date(2026, 2, 15))], { limit: 0 })).toEqual([]);
		expect(format).not.toHaveBeenCalled();
	});

	it("groups Date publishedAt values by month instead of skipping them", () => {
		const groups = groupEntriesByPublishedAt(
			[entry(new Date(2026, 2, 15)), entry(new Date(2026, 2, 20)), entry(new Date(2026, 1, 1))],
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
			[entry(new Date(2026, 6, 1)), entry(new Date(2026, 0, 1)), entry(new Date(2025, 11, 1))],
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
				entry(new Date(2026, 4, 1)),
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
			[entry(new Date(2026, 0, 1)), entry(new Date(2026, 1, 1)), entry(new Date(2026, 2, 1))],
			{ type: "monthly", limit: 2 },
		);

		expect(groups).toHaveLength(2);
		expect(groups.map((group) => group.url)).toEqual(["/archives/2026/01", "/archives/2026/02"]);
	});
});

describe("groupPublishedDates", () => {
	it("keeps local calendar boundaries when timestamps include offsets", () => {
		const values = ["2026-03-31T23:30:00Z", "2026-04-01T00:30:00+02:00", "2025-12-31T23:30:00Z"];
		for (const value of values) {
			const date = new Date(value);
			const year = date.getFullYear();
			const month = String(date.getMonth() + 1).padStart(2, "0");
			expect(groupPublishedDates([value])[0]?.url).toBe(`/archives/${year}/${month}`);
			expect(groupPublishedDates([value], { type: "yearly" })[0]?.url).toBe(`/archives/${year}`);
		}
	});

	it("counts non-adjacent dates after reaching the display limit", () => {
		const dates = [
			null,
			"invalid",
			new Date(2026, 11, 1),
			new Date(2027, 0, 1),
			new Date(2026, 11, 2),
		];
		expect(groupPublishedDates(dates, { limit: 1 })).toEqual([
			{ label: "December 2026", count: 2, url: "/archives/2026/12" },
		]);
		expect(groupPublishedDates(dates, { type: "yearly", limit: -1 })).toEqual([
			{ label: "2026", count: 2, url: "/archives/2026" },
		]);
	});
});
