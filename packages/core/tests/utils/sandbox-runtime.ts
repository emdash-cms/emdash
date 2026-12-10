/**
 * A real `EmDashRuntime` over a test database, with the content callbacks a
 * sandbox runner hands to plugin bridges. Bridge tests use it so plugin
 * content writes run through the same save path as the REST API.
 */

import type { Kysely } from "kysely";

import type { EmDashConfig } from "../../src/astro/integration/runtime.js";
import type { Database } from "../../src/database/types.js";
import { EmDashRuntime } from "../../src/emdash-runtime.js";
import { createHookPipeline } from "../../src/plugins/hooks.js";
import type { ResolvedPlugin } from "../../src/plugins/types.js";

export function createSandboxTestRuntime(
	db: Kysely<Database>,
	options: { config?: EmDashConfig; plugins?: ResolvedPlugin[] } = {},
) {
	const config: EmDashConfig = options.config ?? {};
	const plugins = options.plugins ?? [];
	const pipelineFactoryOptions = { db } as const;
	const hooks = createHookPipeline(plugins, pipelineFactoryOptions);
	const runtime = new EmDashRuntime({
		db,
		storage: null,
		configuredPlugins: plugins,
		sandboxedPlugins: new Map(),
		sandboxedPluginEntries: [],
		hooks,
		enabledPlugins: new Set(plugins.map((plugin) => plugin.id)),
		pluginStates: new Map(),
		config,
		mediaProviders: new Map(),
		mediaProviderEntries: [],
		cronExecutor: null,
		cronScheduler: null,
		emailPipeline: null,
		allPipelinePlugins: plugins,
		pipelineFactoryOptions,
		runtimeDeps: {
			config,
			plugins,
			createDialect: () => {
				throw new Error("createDialect is not used by sandbox bridge tests");
			},
			createStorage: null,
			sandboxEnabled: false,
			sandboxedPluginEntries: [],
			createSandboxRunner: null,
		},
		pipelineRef: { current: hooks },
	});
	const { contentCreate, contentActions } = EmDashRuntime.sandboxContentCallbacks(() => runtime);
	return {
		runtime,
		contentCreate,
		contentActions,
		commentModerate: runtime.handlePluginCommentModerate.bind(runtime),
	};
}
