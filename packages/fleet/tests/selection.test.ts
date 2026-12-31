import { describe, expect, it } from "vitest";

import { resolveFleetConfig } from "../src/config.js";
import { FleetUsageError } from "../src/errors.js";
import { selectSites, type SiteSelection } from "../src/selection.js";

const PATH = "/fleet/fleet.config.ts";

const fleet = resolveFleetConfig(
	{
		name: "agency",
		defaults: { layout: "shared", groups: ["clients"] },
		sites: {
			mill: { url: "https://mill.example.com" },
			bakery: { url: "https://bakery.example.com", groups: ["clients", "priority"] },
			harbour: { url: "https://harbour.example.com", groups: ["internal"] },
			lantern: { url: "https://lantern.example.org", groups: [] },
		},
	},
	PATH,
);

function selected(selection?: SiteSelection, required = false): string[] {
	return selectSites(fleet, selection, { required }).map((site) => site.key);
}

function selectionError(selection: SiteSelection, required = false): FleetUsageError {
	try {
		selectSites(fleet, selection, { required });
	} catch (error) {
		if (error instanceof FleetUsageError) return error;
		throw error;
	}
	throw new Error("expected the selection to be rejected");
}

describe("selectSites", () => {
	it.each<{ selection: SiteSelection | undefined; keys: string[] }>([
		{ selection: undefined, keys: ["mill", "bakery", "harbour", "lantern"] },
		{ selection: { all: true }, keys: ["mill", "bakery", "harbour", "lantern"] },
		{ selection: { sites: ["harbour", "mill"] }, keys: ["mill", "harbour"] },
		{ selection: { groups: ["clients"] }, keys: ["mill", "bakery"] },
		{ selection: { groups: ["priority", "internal"] }, keys: ["bakery", "harbour"] },
		{
			selection: { sites: ["lantern", "bakery"], groups: ["clients"] },
			keys: ["mill", "bakery", "lantern"],
		},
	])("selects $keys in config order for $selection", ({ selection, keys }) => {
		expect(selected(selection)).toEqual(keys);
	});

	it.each<{ selection: SiteSelection; code: string; names: string }>([
		{ selection: { sites: ["bakery", "bakry"] }, code: "SITE_UNKNOWN", names: '"bakry"' },
		{ selection: { groups: ["customers"] }, code: "GROUP_UNKNOWN", names: '"customers"' },
		{ selection: { all: true, sites: ["bakery"] }, code: "SELECTION_CONFLICT", names: "--all" },
		{ selection: { all: true, groups: ["clients"] }, code: "SELECTION_CONFLICT", names: "--all" },
	])("rejects $selection with $code", ({ selection, code, names }) => {
		const error = selectionError(selection);

		expect(error.code).toBe(code);
		expect(error.message).toContain(names);
	});

	it("stops a command that requires a selection when nothing is selected", () => {
		expect(selectionError({}, true).code).toBe("SELECTION_REQUIRED");
	});

	it.each<SiteSelection>([{ all: true }, { sites: ["bakery"] }, { groups: ["internal"] }])(
		"lets a command that requires a selection run with %o",
		(selection) => {
			expect(selected(selection, true).length).toBeGreaterThan(0);
		},
	);
});
