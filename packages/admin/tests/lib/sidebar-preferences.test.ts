import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
	parseSidebarPreferences,
	readSidebarPreferences,
	writeSidebarPreferences,
} from "../../src/lib/sidebar-preferences";

const DEFAULTS = { width: 232, open: true };

describe("parseSidebarPreferences", () => {
	it("restores stored choices", () => {
		expect(parseSidebarPreferences(JSON.stringify({ width: 300, open: false }))).toEqual({
			width: 300,
			open: false,
		});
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
		expect(parseSidebarPreferences(JSON.stringify({ width: "x", open: false }))).toEqual({
			width: 232,
			open: false,
		});
		expect(parseSidebarPreferences(JSON.stringify({ width: 300, open: "no" }))).toEqual({
			width: 300,
			open: true,
		});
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
		expect(readSidebarPreferences()).toEqual({ width: 280, open: false });
	});
});
