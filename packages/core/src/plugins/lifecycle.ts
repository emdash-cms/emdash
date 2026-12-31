import type { Kysely } from "kysely";

import {
	applyRuntimePluginManifestInfo,
	handlePluginDisable,
	handlePluginEnable,
	type RuntimePluginManifestInfo,
} from "../api/handlers/plugins.js";
import type { Database } from "../database/types.js";
import type { SandboxedPluginEntry } from "../emdash-runtime.js";
import { setCronTasksEnabled } from "./cron.js";
import { PluginStateRepository } from "./state.js";
import type { ResolvedPlugin } from "./types.js";

export interface PluginLifecycleRuntime {
	db: Kysely<Database>;
	configuredPlugins: ResolvedPlugin[];
	sandboxedPluginEntries: SandboxedPluginEntry[];
	setPluginStatus(
		pluginId: string,
		status: "active" | "inactive",
		generation?: bigint,
	): Promise<void>;
	syncMarketplacePlugins(): Promise<void>;
	syncRegistryPlugins(): Promise<void>;
	getRuntimePluginManifestInfo?: (pluginId: string) => RuntimePluginManifestInfo | null;
	getPluginMcpTools?: (pluginId?: string) => Promise<
		Array<{
			pluginId: string;
			name: string;
			mcpName: string;
			description: string;
			route: string;
			permission: string;
			destructive: boolean;
		}>
	>;
}

export async function enableRuntimePlugin(runtime: PluginLifecycleRuntime, pluginId: string) {
	const result = await handlePluginEnable(
		runtime.db,
		runtime.configuredPlugins,
		runtime.sandboxedPluginEntries,
		pluginId,
	);
	if (!result.success) return result;

	const generation = new PluginStateRepository(runtime.db).getLastWrittenGeneration();
	const source = result.data.item.source;
	if (source === "registry") await runtime.syncRegistryPlugins();
	else if (source === "marketplace") await runtime.syncMarketplacePlugins();
	try {
		await runtime.setPluginStatus(pluginId, "active", generation);
	} catch (error) {
		console.error(`EmDash: Failed to activate plugin "${pluginId}":`, error);
		try {
			const stateRepo = new PluginStateRepository(runtime.db);
			const state = await stateRepo.get(pluginId);
			if (state) await stateRepo.disable(pluginId, state.version);
		} catch (rollbackError) {
			console.error(`EmDash: Failed to persist plugin "${pluginId}" as inactive:`, rollbackError);
		}
		try {
			await setCronTasksEnabled(runtime.db, pluginId, false, { throwOnError: true });
		} catch (rollbackError) {
			console.error(
				`EmDash: Failed to disable cron tasks for plugin "${pluginId}":`,
				rollbackError,
			);
		}
		return {
			success: false as const,
			error: { code: "PLUGIN_ENABLE_ERROR", message: "Failed to enable plugin" },
		};
	}
	await setCronTasksEnabled(runtime.db, pluginId, true);
	if (source === "registry" || source === "marketplace") {
		result.data.item = applyRuntimePluginManifestInfo(
			result.data.item,
			runtime.getRuntimePluginManifestInfo?.(pluginId),
		);
		if (runtime.getPluginMcpTools) {
			const tools = await runtime.getPluginMcpTools(pluginId);
			result.data.item.mcpTools = tools
				.filter((tool) => tool.pluginId === pluginId)
				.map(({ pluginId: _, name, mcpName, description, route, permission, destructive }) => ({
					name,
					mcpName,
					description,
					route,
					permission,
					destructive,
				}));
		}
	}
	return result;
}

export async function disableRuntimePlugin(runtime: PluginLifecycleRuntime, pluginId: string) {
	const result = await handlePluginDisable(
		runtime.db,
		runtime.configuredPlugins,
		runtime.sandboxedPluginEntries,
		pluginId,
	);
	if (!result.success) return result;

	try {
		await runtime.setPluginStatus(
			pluginId,
			"inactive",
			new PluginStateRepository(runtime.db).getLastWrittenGeneration(),
		);
	} finally {
		await setCronTasksEnabled(runtime.db, pluginId, false);
	}
	return result;
}
