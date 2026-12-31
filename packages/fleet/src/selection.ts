import type { FleetSite, LoadedFleet } from "./config.js";
import { FleetUsageError } from "./errors.js";

export interface SiteSelection {
	/** Site keys. */
	sites?: string[];
	groups?: string[];
	all?: boolean;
}

export interface SelectSitesOptions {
	/** Stop when nothing is selected. Without it, no selection means every site. */
	required?: boolean;
}

function quoted(values: string[]): string {
	return values.map((value) => `"${value}"`).join(", ");
}

/**
 * The selected sites, in the config's order. Sites named by key and sites in a
 * named group add up.
 */
export function selectSites(
	fleet: LoadedFleet,
	selection: SiteSelection = {},
	options: SelectSitesOptions = {},
): FleetSite[] {
	const keys = selection.sites ?? [];
	const groups = selection.groups ?? [];
	const narrowed = keys.length > 0 || groups.length > 0;

	if (selection.all && narrowed) {
		throw new FleetUsageError(
			"SELECTION_CONFLICT",
			"--all can't be combined with --site or --group.",
		);
	}
	if (!narrowed) {
		if (options.required && !selection.all) {
			throw new FleetUsageError(
				"SELECTION_REQUIRED",
				"Select the sites with --site <key>, --group <name> or --all.",
			);
		}
		return fleet.sites;
	}

	const unknownKeys = keys.filter((key) => !fleet.sites.some((site) => site.key === key));
	if (unknownKeys.length > 0) {
		throw new FleetUsageError(
			"SITE_UNKNOWN",
			`${fleet.configPath} has no site ${quoted(unknownKeys)}.`,
		);
	}
	const unknownGroups = groups.filter(
		(group) => !fleet.sites.some((site) => site.groups.includes(group)),
	);
	if (unknownGroups.length > 0) {
		throw new FleetUsageError(
			"GROUP_UNKNOWN",
			`No site in ${fleet.configPath} is in the group ${quoted(unknownGroups)}.`,
		);
	}

	return fleet.sites.filter(
		(site) => keys.includes(site.key) || site.groups.some((group) => groups.includes(group)),
	);
}
