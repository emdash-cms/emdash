import { describe, expect, it } from "vitest";

import { resolveSidebarDrag } from "../../src/lib/sidebar-resize";

const BOUNDS = { min: 200, max: 360 };

describe("resolveSidebarDrag", () => {
	it("follows the pointer between the bounds", () => {
		expect(resolveSidebarDrag(250, false, BOUNDS)).toEqual({ collapsed: false, width: 250 });
		expect(resolveSidebarDrag(400, false, BOUNDS)).toEqual({ collapsed: false, width: 360 });
	});

	it("holds at the minimum until the pointer pulls 72px past it", () => {
		expect(resolveSidebarDrag(129, false, BOUNDS)).toEqual({ collapsed: false, width: 200 });
		expect(resolveSidebarDrag(127, false, BOUNDS).collapsed).toBe(true);
	});

	it("reopens a collapsed sidebar only once the pointer is clear of the collapse line", () => {
		expect(resolveSidebarDrag(135, true, BOUNDS).collapsed).toBe(true);
		expect(resolveSidebarDrag(145, true, BOUNDS)).toEqual({ collapsed: false, width: 200 });
	});
});
