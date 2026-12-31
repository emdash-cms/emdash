/**
 * Plugin management list endpoint
 *
 * GET /_emdash/api/admin/plugins - List all configured plugins with state
 */

import type { APIRoute } from "astro";

import { requirePerm } from "#api/authorize.js";
import { apiError, handleError, unwrapResult } from "#api/error.js";
import { handlePluginList } from "#api/handlers/plugins.js";

export const prerender = false;

export const GET: APIRoute = async ({ locals }) => {
	const { emdash, user } = locals;

	if (!emdash?.db) {
		return apiError("NOT_CONFIGURED", "EmDash is not initialized", 500);
	}

	const denied = requirePerm(user, "plugins:read");
	if (denied) return denied;

	try {
		await emdash.refreshPluginStateIfReady();

		const result = await handlePluginList(
			emdash.db,
			emdash.configuredPlugins,
			emdash.sandboxedPluginEntries,
			emdash.config.marketplace,
			(pluginId) => emdash.getRuntimePluginSettingsSchema(pluginId),
			(pluginId) => emdash.getRuntimePluginManifestInfo(pluginId),
		);
		if (result.success) {
			const tools = await emdash.getPluginMcpTools();
			for (const item of result.data.items) {
				item.mcpTools = tools
					.filter((tool) => tool.pluginId === item.id)
					.map(({ inputSchema: _, outputSchema: __, pluginId: ___, ...tool }) => tool);
			}
		}

		return unwrapResult(result);
	} catch (error) {
		return handleError(error, "Failed to list plugins", "PLUGIN_LIST_ERROR");
	}
};
