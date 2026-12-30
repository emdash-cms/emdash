import type { EmDashHandlers } from "../astro/types.js";
import { isValidScope, VALID_SCOPES } from "../auth/api-tokens.js";

export async function getOAuthDiscoveryScopes(
	emdash: Pick<EmDashHandlers, "getEnabledPluginMcpTools"> | undefined,
	mcpEnabled: boolean,
): Promise<string[]> {
	if (!mcpEnabled) return [...VALID_SCOPES];
	try {
		const tools = (await emdash?.getEnabledPluginMcpTools?.()) ?? [];
		const pluginScopes = new Set(
			tools.map((tool) => `mcp:tools:${tool.pluginId}`).filter(isValidScope),
		);
		return [...VALID_SCOPES, ...pluginScopes];
	} catch (error) {
		console.error("[oauth] Failed to list plugin scopes for discovery:", error);
		return [...VALID_SCOPES];
	}
}
