import {
	localProvider,
	localSiteFetch,
	type ConformanceHarness,
	type LocalProviderOptions,
} from "../../src/conformance/index.js";
import { splitLocalDeployment } from "../../src/conformance/local-provider.js";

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
