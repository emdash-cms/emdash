import type { LoadedFleet } from "../../src/config.js";
import {
	localProvider,
	localSiteFetch,
	type ConformanceHarness,
	type LocalProviderOptions,
} from "../../src/conformance/index.js";
import { splitLocalDeployment } from "../../src/conformance/local-provider.js";
import type {
	FleetProvider,
	ProviderContext,
	ResourceReport,
	SiteSpec,
} from "../../src/provider.js";

export const LOCAL_TOKEN = "local-token-5f1c0d9e7a";

/** A harness whose platform is the local test provider, in a directory per test. */
export function localHarness(overrides: Partial<LocalProviderOptions> = {}): ConformanceHarness {
	return {
		async create(root) {
			const options: LocalProviderOptions = {
				root,
				credentialEnv: ["LOCAL_PLATFORM_TOKEN"],
				...overrides,
			};
			return {
				provider: localProvider(options),
				env: { LOCAL_PLATFORM_TOKEN: LOCAL_TOKEN },
				fetchSite: localSiteFetch(root),
				boundByName: options.databaseByName ? ["database", "mediaStorage"] : ["mediaStorage"],
				siteUrl: (key) => `https://${key}.example.com`,
				async prepareProject(_projectDir, build) {
					options.otherStorage = [build.otherStorage];
				},
				async prepareRepositoryProject(_projectDir, build) {
					options.otherStorage = [build.otherStorage];
				},
				splitDeployment(site) {
					splitLocalDeployment(root, site.names.deployment);
				},
				...(options.schedule === false
					? {}
					: {
							exhaustSchedules() {
								options.maxSchedules = 0;
							},
						}),
			};
		},
	};
}

/** The provider, with `change` applied to each report of what exists for a site. */
export function reporting(
	provider: FleetProvider,
	change: (report: ResourceReport) => ResourceReport,
): FleetProvider {
	return new Proxy(provider, {
		get(target, property) {
			if (property === "withContext") {
				return (context: ProviderContext) => reporting(target.withContext(context), change);
			}
			if (property === "inspect") {
				return async (site: SiteSpec) => change(await target.inspect(site));
			}
			const value: unknown = Reflect.get(target, property, target);
			return typeof value === "function" ? value.bind(target) : value;
		},
	});
}

/**
 * The provider, made unable to name a site's other storage outside a checkout,
 * like a provider that reads the bindings from the project's config.
 */
export function namingStorageFromCheckout(provider: FleetProvider): FleetProvider {
	return reporting(provider, ({ otherStorage: _, staleBindings, ...report }) => {
		const stale = staleBindings?.filter(({ kind }) => kind !== "otherStorage");
		return stale?.length ? { ...report, staleBindings: stale } : report;
	});
}

/** The fleet with some of its provider's methods replaced, in each run of a command. */
export function withProviderMethods(
	fleet: LoadedFleet,
	methods: (provider: FleetProvider) => Partial<FleetProvider>,
): LoadedFleet {
	return {
		...fleet,
		provider: new Proxy(fleet.provider!, {
			get(target, property) {
				if (property !== "withContext") return Reflect.get(target, property, target);
				return (context: ProviderContext) => {
					const provider = target.withContext(context);
					const replaced: Partial<Record<PropertyKey, unknown>> = methods(provider);
					return new Proxy(provider, {
						get(inner, name) {
							if (name in replaced) return replaced[name];
							const value: unknown = Reflect.get(inner, name, inner);
							return typeof value === "function" ? value.bind(inner) : value;
						},
					});
				};
			},
		}),
	};
}
