/**
 * Plugin management single plugin endpoint
 *
 * GET /_emdash/api/admin/plugins/:id - Get plugin details
 */

import type { APIRoute } from "astro";

import { requirePerm } from "#api/authorize.js";
import { apiError, handleError, unwrapResult } from "#api/error.js";
import { handlePluginGet } from "#api/handlers/plugins.js";

export const prerender = false;

export const GET: APIRoute = async ({ params, locals }) => {
	const { emdash, user } = locals;
	const { id } = params;

	if (!emdash?.db) {
		return apiError("NOT_CONFIGURED", "EmDash is not initialized", 500);
	}

	const denied = requirePerm(user, "plugins:read");
	if (denied) return denied;

	if (!id) {
		return apiError("INVALID_REQUEST", "Plugin ID required", 400);
	}

	try {
		await emdash.refreshPluginStateIfReady();

		const result = await handlePluginGet(
			emdash.db,
			emdash.configuredPlugins,
			emdash.sandboxedPluginEntries,
			id,
			emdash.config.marketplace,
			(pluginId) => emdash.getRuntimePluginSettingsSchema(pluginId),
			(pluginId) => emdash.getRuntimePluginManifestInfo(pluginId),
		);
		if (result.success) {
			const tools = await emdash.getPluginMcpTools(id);
			result.data.item.mcpTools = tools.map(
				({ inputSchema: _, outputSchema: __, pluginId: ___, ...tool }) => tool,
			);
		}

		return unwrapResult(result);
	} catch (error) {
		return handleError(error, "Failed to get plugin", "PLUGIN_GET_ERROR");
	}
};
