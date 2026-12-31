import { unboundStorage } from "./adopt.js";
import type { FleetSite, LoadedFleet } from "./config.js";
import { FleetUsageError } from "./errors.js";
import {
	FleetProviderError,
	namePrefix,
	requireProvider,
	siteSpec,
	type FleetProvider,
	type ResourceKind,
	type ResourceReport,
	type SiteSpec,
	wasDeleted,
} from "./provider.js";
import {
	ENCRYPTION_KEY_SECRET,
	failureText,
	provisionSharedSite,
	type ProvisionedSite,
	type RunOptions,
	type SiteSetupOptions,
} from "./provision.js";
import { createRedactor, errorMessage, type Redactor } from "./redact.js";
import { commandResult, type CommandResult, type SiteStep } from "./result.js";
import { selectSites, type SiteSelection } from "./selection.js";
import {
	checkOwnership,
	readMarker,
	readSiteDatabase,
	type SiteDatabaseState,
} from "./site-database.js";

/** Removed first to last, so the database, which says whose the site is, goes last. */
const ABANDON_ORDER: ResourceKind[] = [
	"domain",
	"schedule",
	"deployment",
	"otherStorage",
	"sessionStore",
	"mediaStorage",
	"database",
];

export interface ReconcileOptions
	extends Omit<SiteSetupOptions, "admin" | "title" | "tagline">, RunOptions {
	/** Which sites to compare with the platform. A selection is required. */
	select: SiteSelection;
}

/** A site key under the fleet's name prefix whose resources no entry names. */
export interface UnnamedSite {
	key: string;
	/** The fleet in the site's marker, when its database has one. */
	fleet?: string;
	/** When the marker says the site was removed. */
	removedAt?: string;
	/** Why it isn't known whether the site has a marker: its database or the marker couldn't be read. */
	markerUnknown?: string;
}

export interface ReconcileResult extends CommandResult<ProvisionedSite> {
	unnamed: UnnamedSite[];
	/** Why `unnamed` isn't the whole list, when the platform couldn't be asked for it. */
	unnamedIncomplete?: string;
}

interface Reconciliation {
	fleet: LoadedFleet;
	provider: FleetProvider;
	redact: Redactor;
	options: ReconcileOptions;
}

/**
 * How many resources exist for a site that has no database. Storage that the
 * site's entry names doesn't count: it can be there before the site is.
 */
export function resourcesWithoutDatabase(spec: SiteSpec, report: ResourceReport): number {
	const { mediaStorage, sessionStore, otherStorage } = spec.resources;
	const found = Object.keys(report.found).filter(
		(kind) =>
			!(kind === "mediaStorage" && mediaStorage) && !(kind === "sessionStore" && sessionStore),
	);
	const other = (report.otherStorage ?? []).filter((storage) => !otherStorage?.[storage.binding]);
	return found.length + other.length;
}

function settled(
	site: FleetSite,
	status: "failed" | "skipped" | "waiting",
	step: string,
	detail: string,
	code?: string,
): ProvisionedSite {
	return {
		key: site.key,
		status,
		steps: [{ name: step, status, detail }],
		url: site.url,
		...(code ? { error: { code, message: detail } } : {}),
	};
}

async function reconcileSite(
	{ fleet, provider, redact, options }: Reconciliation,
	site: FleetSite,
): Promise<ProvisionedSite> {
	const notify = (reconciled: ProvisionedSite) => {
		for (const step of reconciled.steps) options.onStep?.(site.key, step);
		return reconciled;
	};
	if (site.layout !== "shared") {
		return notify(
			settled(site, "skipped", "layout", "this version doesn't reconcile repo sites yet"),
		);
	}
	const spec = siteSpec(fleet, site);
	try {
		const report = await provider.inspect(spec);
		if (report.split) {
			return notify(
				settled(
					site,
					"waiting",
					"resources",
					`${spec.names.deployment} splits its traffic between versions, so its bindings don't say which storage the site runs on. Finish or roll back that deployment, then run reconcile again`,
				),
			);
		}
		if (!report.found.database) {
			const others = resourcesWithoutDatabase(spec, report);
			return notify(
				others === 0
					? settled(
							site,
							"skipped",
							"resources",
							`the site has no database yet: create it with provision ${site.key}`,
						)
					: settled(
							site,
							"failed",
							"resources",
							`the database ${spec.names.database} is missing, and other resources under the site's names exist`,
							"DATABASE_MISSING",
						),
			);
		}

		const db = await provider.connectDatabase(spec);
		let state;
		try {
			state = await readSiteDatabase(db);
		} finally {
			await db.destroy();
		}
		const { marker } = state;
		// Asked only of a site that is otherwise complete, so it costs no request elsewhere.
		const boundToNoDatabase = async () =>
			report.found.deployment && !(await provider.boundDatabase(spec))
				? settled(
						site,
						"failed",
						"resources",
						`${report.found.deployment.name} is bound to no database`,
						"STORAGE_NOT_BOUND",
					)
				: undefined;
		const own =
			marker && marker !== "invalid" && marker.fleet === fleet.name && marker.key === site.key
				? marker
				: undefined;
		// A removal can be recorded in the database found by name while the site runs on
		// another one, so it counts first; past it, that database decides nothing.
		if (own?.removedAt) {
			return notify(
				settled(
					site,
					"skipped",
					"marker",
					`removed on ${own.removedAt}: bring it back with reconcile --site ${site.key} --restore`,
				),
			);
		}
		if (report.staleBindings?.some((entry) => entry.kind === "database")) {
			return notify(
				settled(
					site,
					"failed",
					"resources",
					unboundStorage(site.key, report.staleBindings),
					"STORAGE_NOT_BOUND",
				),
			);
		}
		if (
			state.foreign ||
			marker === "invalid" ||
			(marker && (marker.fleet !== fleet.name || marker.key !== site.key))
		) {
			const ownership = checkOwnership(spec, state);
			return notify(
				settled(
					site,
					"failed",
					"marker",
					`the database ${spec.names.database} ${ownership.owned ? "isn't this site's" : ownership.reason}`,
					"SITE_NOT_OWNED",
				),
			);
		}
		if (marker?.origin === "provisioned") {
			if (state.users.length === 0) {
				return notify(
					settled(
						site,
						"waiting",
						"setup",
						`setup stopped before the site had its Admin: finish it with provision ${site.key} --admin <email>`,
					),
				);
			}
			const hasKey = (await provider.listSecretNames(spec)).includes(ENCRYPTION_KEY_SECRET);
			if (
				state.setupComplete &&
				hasKey &&
				report.missing.length === 0 &&
				report.otherStorage !== undefined &&
				!report.staleBindings?.length
			) {
				const unbound = await boundToNoDatabase();
				if (unbound) return notify(unbound);
				return notify({
					key: site.key,
					status: "done",
					steps: [
						{
							name: "resources",
							status: "done",
							detail:
								state.adminHasPasskey || options.externalAuth
									? "nothing is missing"
									: `nothing is missing; its Admin has no passkey yet. With EmDash's own sign-in, provision ${site.key} issues a sign-in link`,
						},
					],
					url: site.url,
				});
			}
			return await provisionSharedSite({
				fleet,
				site,
				spec,
				provider,
				env: options.env ?? process.env,
				redact,
				dryRun: false,
				setup: options,
				onStep: options.onStep,
				dependencies: options.dependencies ?? {},
			});
		}

		if (!marker && !state.setupComplete) {
			return notify(
				settled(
					site,
					"waiting",
					"setup",
					`provisioning stopped before setup: finish it with provision ${site.key} --admin <email>`,
				),
			);
		}
		if (report.staleBindings?.length) {
			return notify(
				settled(
					site,
					"failed",
					"resources",
					unboundStorage(site.key, report.staleBindings),
					"STORAGE_NOT_BOUND",
				),
			);
		}
		const absent = (["schedule", "domain"] as const).filter((kind) =>
			report.missing.includes(kind),
		);
		if (absent.length > 0) {
			return notify(
				settled(
					site,
					"failed",
					"resources",
					`an adopted site, missing its ${absent.join(" and its ")}`,
					"RESOURCE_MISSING",
				),
			);
		}
		const unbound = await boundToNoDatabase();
		if (unbound) return notify(unbound);
		return notify({
			key: site.key,
			status: "done",
			steps: [
				{
					name: "resources",
					status: "done",
					detail: `an adopted site with its schedule and domain${
						report.otherStorage === undefined
							? "; the provider can't name the site's other storage, for example because the project has no build, so build it and run reconcile again"
							: ""
					}`,
				},
			],
			url: site.url,
		});
	} catch (error) {
		const message = failureText(error, redact);
		return notify(
			settled(
				site,
				"failed",
				"reconcile",
				message,
				error instanceof FleetUsageError || error instanceof FleetProviderError
					? error.code
					: "RECONCILE_FAILED",
			),
		);
	}
}

async function unnamedSites(
	fleet: LoadedFleet,
	provider: FleetProvider,
	redact: Redactor,
): Promise<UnnamedSite[]> {
	const prefix = `${namePrefix(fleet)}-`;
	const named = new Set<string>();
	for (const site of fleet.sites) {
		named.add(site.key);
		for (const name of [
			site.resources.worker,
			site.resources.database,
			...Object.values(site.resources.otherStorage ?? {}),
		]) {
			if (name?.startsWith(prefix)) named.add(name.slice(prefix.length));
		}
	}
	const keys = (await provider.listSiteKeys(namePrefix(fleet))).filter((key) => !named.has(key));
	const unnamed: UnnamedSite[] = [];
	for (const key of keys.toSorted()) {
		const spec: SiteSpec = siteSpec(fleet, {
			key,
			url: `https://${key}.invalid`,
			layout: "shared",
			groups: [],
			sharedBindings: [],
			resources: {},
		});
		let marker;
		let markerUnknown: string | undefined;
		try {
			// oxlint-disable-next-line no-await-in-loop -- one site at a time, within the provider's request budget
			const db = await provider.connectDatabase(spec);
			try {
				// oxlint-disable-next-line no-await-in-loop -- as above
				marker = await readMarker(db);
			} finally {
				// oxlint-disable-next-line no-await-in-loop -- as above
				await db.destroy();
			}
		} catch (error) {
			if (error instanceof FleetProviderError && error.code === "RATE_LIMITED") throw error;
			markerUnknown = redact(errorMessage(error));
		}
		if (marker === "invalid") markerUnknown = "the database holds a marker this version can't read";
		unnamed.push({
			key,
			...(markerUnknown ? { markerUnknown } : {}),
			...(marker && marker !== "invalid" ? { fleet: marker.fleet } : {}),
			...(marker && marker !== "invalid" && marker.removedAt
				? { removedAt: marker.removedAt }
				: {}),
		});
	}
	return unnamed;
}

/**
 * Compares the selected entries with the platform. Finishes the provisioning
 * of a site this fleet provisioned, reports an adopted site whose schedule or
 * domain is missing, skips a removed site, and lists the resources under the
 * fleet's name prefix that no entry names. A site whose traffic is split waits,
 * and a site that runs on other storage than the storage found by name fails.
 */
export async function reconcile(
	fleet: LoadedFleet,
	options: ReconcileOptions,
): Promise<ReconcileResult> {
	const sites = selectSites(fleet, options.select, { required: true });
	const redact = createRedactor();
	const { provider, credentials } = requireProvider(fleet, "reconcile", {
		env: options.env ?? process.env,
		dryRun: false,
		log: () => {},
		redact,
	});
	for (const credential of credentials) redact.add(credential);

	const reconciled: ProvisionedSite[] = [];
	let refused = false;
	for (const site of sites) {
		if (refused) {
			const unstarted = settled(site, "skipped", "reconcile", "not started after the rate limit");
			options.onStep?.(site.key, unstarted.steps[0]!);
			reconciled.push(unstarted);
			continue;
		}
		// oxlint-disable-next-line no-await-in-loop -- one site at a time, within the provider's request budget
		const result = await reconcileSite({ fleet, provider, redact, options }, site);
		refused = result.error?.code === "RATE_LIMITED";
		reconciled.push(result);
	}
	if (refused) {
		return {
			...commandResult("reconcile", reconciled),
			unnamed: [],
			unnamedIncomplete: "not read after the rate limit",
		};
	}
	try {
		return {
			...commandResult("reconcile", reconciled),
			unnamed: await unnamedSites(fleet, provider, redact),
		};
	} catch (error) {
		return {
			...commandResult("reconcile", reconciled),
			unnamed: [],
			unnamedIncomplete: redact(errorMessage(error)),
		};
	}
}

/** Why a site can't be abandoned any more, or `undefined` while nobody has used it. */
function abandonRefusal(spec: SiteSpec, state: SiteDatabaseState): string | undefined {
	const ownership = checkOwnership(spec, state);
	if (!ownership.owned) return `the database ${spec.names.database} ${ownership.reason}`;
	if (state.marker && state.marker !== "invalid" && state.marker.removedAt) {
		return "the site was removed, and a removed site keeps its data";
	}
	if (state.users.some((user) => user.signedIn)) return "its Admin has signed in";
	if (state.adminHasPasskey) return "its Admin has registered a passkey";
	if (state.users.length > 1 || state.users.some((user) => !user.isAdmin)) {
		return "the site has users besides its first Admin";
	}
	return undefined;
}

/**
 * Whether `--abandon` keeps the site's storage of this kind, or of this other
 * storage binding: storage the entry names under `resources` can be older than
 * the site, and another site can use it too.
 */
function keptByEntry(spec: SiteSpec, kind: ResourceKind, binding?: string): boolean {
	const named = spec.resources;
	if (kind === "mediaStorage") return named.mediaStorage !== undefined;
	if (kind === "sessionStore") return named.sessionStore !== undefined;
	return (
		kind === "otherStorage" && binding !== undefined && named.otherStorage?.[binding] !== undefined
	);
}

export interface AbandonOptions extends Pick<RunOptions, "env" | "onStep"> {
	/**
	 * Asked once, with the resources that would be deleted and the storage the
	 * entry names, which stays. Deletes only on `true`.
	 */
	confirm: (resources: string[], kept: string[]) => Promise<boolean>;
}

/**
 * Deletes the resources of a provisioning nobody has used yet, except the
 * storage its entry names. Stops before deleting anything when the database
 * isn't this site's, or when its Admin has signed in or registered a passkey,
 * or it has any other user.
 */
export async function abandon(
	fleet: LoadedFleet,
	key: string,
	options: AbandonOptions,
): Promise<CommandResult<ProvisionedSite>> {
	const site = fleet.sites.find((candidate) => candidate.key === key);
	if (!site) {
		throw new FleetUsageError("SITE_UNKNOWN", `${fleet.configPath} has no site "${key}".`);
	}
	const redact = createRedactor();
	const { provider, credentials } = requireProvider(fleet, "reconcile --abandon", {
		env: options.env ?? process.env,
		dryRun: false,
		log: () => {},
		redact,
	});
	for (const credential of credentials) redact.add(credential);
	if (site.layout !== "shared") {
		throw new FleetUsageError(
			"LAYOUT_UNSUPPORTED",
			`"${key}" has the repo layout, which this version of emdash-fleet can't abandon.`,
		);
	}
	const refuse = (reason: string) =>
		new FleetUsageError(
			"ABANDON_REFUSED",
			`"${key}" wasn't abandoned: ${reason}. Nothing was deleted.`,
		);

	const spec = siteSpec(fleet, site);
	const report = await provider.inspect(spec);
	const listed = ABANDON_ORDER.flatMap((kind) => {
		if (kind === "otherStorage") {
			return (report.otherStorage ?? []).map((storage) => ({
				name: `${kind} ${storage.name}`,
				kept: keptByEntry(spec, kind, storage.binding),
			}));
		}
		const found = report.found[kind];
		return found ? [{ name: `${kind} ${found.name}`, kept: keptByEntry(spec, kind) }] : [];
	});
	const resources = listed.filter(({ kept }) => !kept).map(({ name }) => name);
	const kept = listed.filter((resource) => resource.kept).map(({ name }) => name);
	const keptNote = kept.length > 0 ? `; kept ${kept.join(", ")}, which the entry names` : "";
	const steps: SiteStep[] = [];
	const finish = (status: "done" | "skipped" | "failed", detail: string, code?: string) => {
		const step: SiteStep = { name: "abandon", status, detail: redact(detail) };
		steps.push(step);
		options.onStep?.(key, step);
		return commandResult<ProvisionedSite>("reconcile", [
			{
				key,
				status,
				steps,
				url: site.url,
				...(code ? { error: { code, message: step.detail ?? "" } } : {}),
			},
		]);
	};
	if (resources.length === 0) {
		return finish(
			"skipped",
			kept.length > 0 ? `nothing to delete${keptNote}` : "nothing exists for the site",
		);
	}
	if (!report.found.database) {
		throw refuse(
			`the database ${spec.names.database} doesn't exist, so the other resources can't be told from someone else's`,
		);
	}

	if (report.otherStorage === undefined) {
		throw refuse(
			`the provider can't tell which other storage the site has. Build the project first, or, if it is built, run provision ${key} --dry-run to see which storage name it refuses`,
		);
	}

	const { database } = report.found;
	const abandonReason = async () => {
		const db = await provider.connectDatabase(spec);
		try {
			return abandonRefusal(spec, await readSiteDatabase(db));
		} finally {
			await db.destroy();
		}
	};
	const requireUnused = async () => {
		const bound = await provider.boundDatabase(spec).catch((error: unknown) => {
			if (error instanceof FleetProviderError && error.code === "DEPLOYMENT_SPLIT") {
				throw refuse(
					`${spec.names.deployment} splits its traffic between versions, so the database it runs on can't be told. Finish or roll back that deployment first`,
				);
			}
			throw error;
		});
		if (bound ? bound.id !== database.id : report.found.deployment !== undefined) {
			throw refuse(
				`${spec.names.deployment} is bound to ${bound ? `the ${wasDeleted(bound) ? "deleted " : ""}database ${bound.name}` : "no database"}, not to ${spec.names.database}`,
			);
		}
		const refusal = await abandonReason().catch((error: unknown) => {
			if (error instanceof FleetProviderError) throw error;
			throw new FleetProviderError(
				"PLATFORM_ERROR",
				redact(
					`"${key}" wasn't abandoned: the database ${spec.names.database} couldn't be read: ${errorMessage(error)}. Nothing was deleted.`,
				),
			);
		});
		if (refusal) throw refuse(refusal);
	};
	await requireUnused();

	if (!(await options.confirm(resources, kept))) return finish("skipped", "not confirmed");
	// Someone may have signed in while the question was open.
	await requireUnused();
	try {
		await provider.deleteResources(
			// A provider keeps the storage of a shared binding, so the entry's bindings stay.
			{
				...spec,
				sharedBindings: [...spec.sharedBindings, ...Object.keys(spec.resources.otherStorage ?? {})],
			},
			ABANDON_ORDER.filter((kind) => kind === "otherStorage" || !keptByEntry(spec, kind)),
		);
	} catch (error) {
		const rateLimited = error instanceof FleetProviderError && error.code === "RATE_LIMITED";
		return finish("failed", errorMessage(error), rateLimited ? error.code : "ABANDON_FAILED");
	}
	return finish("done", `deleted ${resources.join(", ")}${keptNote}`);
}
