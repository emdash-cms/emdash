import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
	parseSidebarPreferences,
	readSidebarPreferences,
	writeSidebarPreferences,
} from "../../src/lib/sidebar-preferences";

const DEFAULTS = { width: 232, open: true, foldedGroups: [] };

describe("parseSidebarPreferences", () => {
	it("restores stored choices", () => {
		expect(
			parseSidebarPreferences(JSON.stringify({ width: 300, open: false, foldedGroups: ["admin"] })),
		).toEqual({ width: 300, open: false, foldedGroups: ["admin"] });
	});

	it.each([null, "", "not json", "[]", "42", "null", '"wide"'])(
		"falls back to the defaults for %j",
		(raw) => {
			expect(parseSidebarPreferences(raw)).toEqual(DEFAULTS);
		},
	);

	it.each([199, 361, 5000, -1, "300", null])(
		"ignores the out-of-range or invalid width %j",
		(width) => {
			expect(parseSidebarPreferences(JSON.stringify({ width, open: false })).width).toBe(232);
		},
	);

	it("keeps the valid fields when another one is invalid", () => {
		expect(
			parseSidebarPreferences(
				JSON.stringify({ width: "x", open: "no", foldedGroups: ["admin", 3, null, "custom-shop"] }),
			),
		).toEqual({ width: 232, open: true, foldedGroups: ["admin", "custom-shop"] });
	});
});

describe("writeSidebarPreferences", () => {
	beforeEach(() => {
		localStorage.clear();
	});

	afterEach(() => {
		localStorage.clear();
	});

	it("updates one field without losing the others", () => {
		writeSidebarPreferences({ width: 280 });
		writeSidebarPreferences({ open: false });
		writeSidebarPreferences({ foldedGroups: ["manage"] });
		expect(readSidebarPreferences()).toEqual({
			width: 280,
			open: false,
			foldedGroups: ["manage"],
		});
	});
});
