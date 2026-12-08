import { describe, expect, it, vi } from "vitest";

vi.mock("cloudflare:workers", () => ({
	WorkerEntrypoint: class {
		ctx: unknown;
		env: unknown;
		constructor(ctx: unknown, env: unknown) {
			this.ctx = ctx;
			this.env = env;
		}
	},
}));

import { normalizePluginCapabilities } from "emdash";
import { PLUGIN_OPERATIONS } from "emdash/internal/plugins/operations";

import { PluginBridge } from "../../src/sandbox/bridge.js";

const ALL_CAPABILITIES = [
	...new Set(
		Object.values(PLUGIN_OPERATIONS).flatMap(({ capability }) =>
			capability === null ? [] : [capability],
		),
	),
	"network:request:unrestricted",
];

const GATED_RPC_OPERATIONS = Object.entries(PLUGIN_OPERATIONS).flatMap(
	([operation, { capability, rpcMethod }]) =>
		capability === null || rpcMethod === null ? [] : [{ operation, capability, rpcMethod }],
);

function grantedWithout(capability: string): string[] {
	return normalizePluginCapabilities(
		ALL_CAPABILITIES.filter(
			(granted) => !normalizePluginCapabilities([granted]).includes(capability),
		),
	);
}

function makeBridge(capabilities: string[]) {
	return new PluginBridge(
		{
			props: {
				pluginId: "operation-capabilities",
				pluginVersion: "1.0.0",
				capabilities,
				allowedHosts: [],
				storageCollections: [],
			},
		} as never,
		{ DB: {} } as never,
	);
}

describe("PluginBridge operation capabilities", () => {
	it.each(GATED_RPC_OPERATIONS)(
		"refuses $rpcMethod without $capability",
		async ({ capability, rpcMethod }) => {
			const bridge = makeBridge(grantedWithout(capability));
			const method: unknown = Reflect.get(bridge, rpcMethod);
			if (typeof method !== "function") throw new Error(`PluginBridge has no ${rpcMethod}`);
			await expect(Promise.resolve().then(() => Reflect.apply(method, bridge, []))).rejects.toThrow(
				new Error(`Missing capability: ${capability}`),
			);
		},
	);
});
