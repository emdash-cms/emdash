import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { runMigrations } from "emdash/db";
import { afterEach, beforeEach } from "vitest";

import { resolveFleetConfig, type LoadedFleet, type SiteEntry } from "../config.js";
import type { FleetEnv } from "../env.js";
import {
	siteSpec,
	type BuildInfo,
	type FleetProvider,
	type ProviderContext,
	type ResourceRef,
	type ResourceReport,
	type SiteSpec,
} from "../provider.js";
import { FIXTURE_VERSION, writeProjectFixture } from "./project.js";

/** One platform, empty at the start, for one test. */
export interface ConformancePlatform {
	/** The provider as a fleet config names it, before `withContext`. */
	provider: FleetProvider;
	/** Values for the variables in the provider's `credentialEnv`. */
	env: FleetEnv;
	/** Answers requests to the sites the platform serves. */
	fetchSite: typeof globalThis.fetch;
	/** A URL the platform can serve the site `key` at. */
	siteUrl(key: string): string;
	/**
	 * Adds the provider's own build output to the fixture project, with one
	 * more storage binding, named by `options.otherStorage`, besides the
	 * database, media and session bindings.
	 */
	prepareProject(projectDir: string, options: { otherStorage: string }): Promise<void>;
	/**
	 * Writes the project source that the provider's `writeRepositoryConfig`
	 * edits into an empty directory, as a template for a `repo` site holds it,
	 * with the same storage bindings as `prepareProject`. Omit for a provider
	 * without `writeRepositoryConfig`.
	 */
	prepareRepositoryProject?(projectDir: string, options: { otherStorage: string }): Promise<void>;
	/**
	 * The storage a deployment binds by its name instead of its ID, so the site
	 * reaches a resource created again under that name without another deploy.
	 * The tests need session stores and other storage to be bound by ID.
	 */
	boundByName?: ("database" | "mediaStorage")[];
	/** Leaves the platform without a schedule for one more site. Omit when it has no such limit. */
	exhaustSchedules?(): Promise<void> | void;
	/**
	 * Splits the traffic of the site's running deployment between two versions,
	 * as a gradual deployment does. Omit when the platform has no such deployments.
	 */
	splitDeployment?(site: SiteSpec): Promise<void> | void;
	cleanup?(): Promise<void> | void;
}

export interface ConformanceHarness {
	/** `root` is an empty directory that holds the fleet config and is removed after the test. */
	create(root: string): Promise<ConformancePlatform>;
}

/** The fixture project's storage binding besides the database, media and session bindings. */
export const OTHER_STORAGE = "CACHE";

export type Operation = Exclude<keyof FleetProvider, "name" | "credentialEnv" | "withContext">;

/** What the provider in the fleet config was asked to do during a test. */
export interface Observed {
	/** What a run created, without what a dry run would create. */
	created: ResourceRef[];
	deploySecrets: (Record<string, string> | undefined)[];
	calls: Operation[];
	/** Fails the next call of this operation outside a dry run, once. */
	failNext?: Operation;
	/** What that call throws. Default: an error that names the operation. */
	failure?: Error;
}

/**
 * Wraps a provider so a test can see what a command asks of it and make one
 * operation fail. Methods run on the provider itself, which keeps a class's
 * private fields working.
 */
function observe(provider: FleetProvider, observed: Observed, dryRun = false): FleetProvider {
	return new Proxy(provider, {
		get(target, property) {
			const value: unknown = Reflect.get(target, property, target);
			if (typeof value !== "function") return value;
			if (property === "withContext") {
				return (context: ProviderContext) =>
					observe(target.withContext(context), observed, context.dryRun);
			}
			return async (...args: unknown[]) => {
				// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- every other function member is an operation
				const operation = property as Operation;
				observed.calls.push(operation);
				if (!dryRun && observed.failNext === operation) {
					observed.failNext = undefined;
					throw observed.failure ?? new Error(`injected failure in ${operation}`);
				}
				if (operation === "deploy") {
					// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- deploy's third argument
					observed.deploySecrets.push(args[2] as Record<string, string> | undefined);
				}
				const result: unknown = await Reflect.apply(value, target, args);
				if (dryRun) return result;
				const refs = Array.isArray(result) ? result : [result];
				for (const ref of refs) {
					if (ref && typeof ref === "object" && "created" in ref && ref.created === true) {
						// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- an object with `created` is a ResourceRef
						observed.created.push(ref as ResourceRef);
					}
				}
				return result;
			};
		},
	});
}

/** The platform, fleet and fixture project of the test that is running. */
export interface ConformanceRun {
	/** The directory of the fleet config; the fixture project is `site` in it. */
	readonly root: string;
	readonly platform: ConformancePlatform;
	readonly observed: Observed;
	readonly build: BuildInfo;
	context(overrides?: Partial<ProviderContext>): ProviderContext;
	/** The platform's provider for this run, without the observation a fleet's provider has. */
	provider(overrides?: Partial<ProviderContext>): FleetProvider;
	/** A fleet of `shared` sites on the platform. Its provider records into `observed`. */
	fleet(sites?: Record<string, Partial<SiteEntry>>, name?: string): LoadedFleet;
	spec(fleet: LoadedFleet, key?: string): SiteSpec;
	inspect(fleet: LoadedFleet, key?: string): Promise<ResourceReport>;
	/**
	 * Puts a site on the platform through the provider alone: its storage, a
	 * migrated database, a deployment, the schedule and the domain.
	 */
	createSite(fleet: LoadedFleet, key?: string): Promise<{ deploymentId: string }>;
}

/** Gives each test of the surrounding `describe` an empty platform and a fixture project. */
export function useConformancePlatform(harness: ConformanceHarness): ConformanceRun {
	let root: string;
	let platform: ConformancePlatform;
	let observed: Observed;

	beforeEach(async () => {
		root = await realpath(await mkdtemp(join(tmpdir(), "emdash-fleet-conformance-")));
		platform = await harness.create(root);
		await writeProjectFixture(join(root, "site"));
		await platform.prepareProject(join(root, "site"), { otherStorage: OTHER_STORAGE });
		observed = { created: [], deploySecrets: [], calls: [] };
	});

	afterEach(async () => {
		await platform.cleanup?.();
		await rm(root, { recursive: true, force: true });
	});

	const run: ConformanceRun = {
		get root() {
			return root;
		},
		get platform() {
			return platform;
		},
		get observed() {
			return observed;
		},
		get build() {
			return { projectDir: join(root, "site"), version: FIXTURE_VERSION };
		},
		context: (overrides) => ({
			env: platform.env,
			fleetDir: root,
			processEnv: {},
			dryRun: false,
			log: () => {},
			...overrides,
		}),
		provider: (overrides) => platform.provider.withContext(run.context(overrides)),
		fleet: (sites = { bakery: {} }, name = "conformance") =>
			resolveFleetConfig(
				{
					name,
					provider: observe(platform.provider, observed),
					defaults: { layout: "shared", project: "./site" },
					sites: Object.fromEntries(
						Object.entries(sites).map(([key, entry]) => [
							key,
							{ url: platform.siteUrl(key), ...entry },
						]),
					),
				},
				join(root, "fleet.config.ts"),
			),
		spec: (fleet, key = "bakery") =>
			siteSpec(
				fleet,
				fleet.sites.find((site) => site.key === key)!,
			),
		inspect: (fleet, key) => run.provider().inspect(run.spec(fleet, key)),
		async createSite(fleet, key) {
			const provider = run.provider();
			const site = run.spec(fleet, key);
			await provider.ensureDatabase(site);
			await provider.ensureMediaStorage(site);
			await provider.ensureSessionStore(site);
			await provider.ensureOtherStorage(site, run.build);
			const db = await provider.connectDatabase(site);
			try {
				await runMigrations(db);
			} finally {
				await db.destroy();
			}
			const config = await provider.writeDeployConfig(site, run.build);
			const deployed = await provider.deploy(site, config.path, {
				CONFORMANCE_SECRET: "conformance-secret-value",
			});
			await provider.ensureSchedule(site);
			await provider.attachDomain(site);
			return deployed;
		},
	};
	return run;
}
