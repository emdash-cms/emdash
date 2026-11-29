import { beforeEach } from "vitest";

import type { LoadedFleet } from "../config.js";
import type { CommandDependencies, ProvisionOptions } from "../provision.js";
import type { SiteResult } from "../result.js";
import { readSiteDatabase, type SiteDatabaseState } from "../site-database.js";
import type { ConformanceRun } from "./harness.js";
import { connectionMigrator } from "./project.js";

export const ADMIN = "owner@example.com";

/** What the command tests share besides the platform. */
export interface CommandRun {
	/** Replaced for each test, so a test can swap one dependency. */
	readonly dependencies: CommandDependencies;
	options(extra?: Partial<ProvisionOptions>): ProvisionOptions;
	siteDatabase(fleet: LoadedFleet, key?: string): Promise<SiteDatabaseState>;
}

/** Each step's status by its name. */
export function statuses(site: SiteResult): Record<string, string> {
	return Object.fromEntries(site.steps.map((step) => [step.name, step.status]));
}

/**
 * The commands' dependencies for the test that is running: requests go to the
 * platform's sites, and migrations run through the provider's connection.
 */
export function useCommands(run: ConformanceRun): CommandRun {
	let dependencies: CommandDependencies;

	beforeEach(() => {
		const provider = run.provider();
		dependencies = {
			fetch: run.platform.fetchSite,
			migrator: connectionMigrator((site) => provider.connectDatabase(site)),
			sleep: async () => {},
		};
	});

	return {
		get dependencies() {
			return dependencies;
		},
		options: (extra = {}) => ({
			admin: ADMIN,
			title: "Corner Bakery",
			signInLink: true,
			healthTimeoutMs: 1000,
			env: run.platform.env,
			dependencies,
			...extra,
		}),
		async siteDatabase(fleet, key) {
			const db = await run.provider().connectDatabase(run.spec(fleet, key));
			try {
				return await readSiteDatabase(db);
			} finally {
				await db.destroy();
			}
		},
	};
}
