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
	// eslint-disable-next-line typescript/no-extraneous-class -- Cloudflare RPC base class stub
	RpcTarget: class {},
}));

import { pluginOperationRpcMethods } from "emdash/internal/plugins/operations";

import { PluginBridge } from "../../src/sandbox/bridge.js";
import { PluginRuntimeBridge } from "../../src/sandbox/runtime-bridge.js";
import { generatePluginWrapper } from "../../src/sandbox/wrapper.js";

// A sandboxed plugin holds the bridge as `env.BRIDGE`, and Workers RPC serves
// every method on the class prototype to it. TypeScript's `private` does not
// exist at run time, so anything on the prototype is plugin-callable.
describe("PluginBridge RPC surface", () => {
	const rpcMethods = Object.getOwnPropertyNames(PluginBridge.prototype).filter(
		(name) => name !== "constructor",
	);

	it("serves only the methods the generated plugin wrapper calls", () => {
		const wrapper = generatePluginWrapper({
			id: "rpc-surface",
			version: "1.0.0",
			capabilities: [],
			allowedHosts: [],
			storage: {},
			hooks: [],
			routes: [],
			admin: {},
		});

		expect(rpcMethods).toContain("contentList");
		expect(rpcMethods.filter((name) => !wrapper.includes(`.${name}(`))).toEqual([]);
	});

	it("serves exactly the methods the plugin operation table lists", () => {
		expect(rpcMethods.toSorted()).toEqual(pluginOperationRpcMethods().toSorted());
	});
});

describe("PluginRuntimeBridge RPC surface", () => {
	it("serves only methods the plugin operation table lists", () => {
		const rpcMethods = Object.getOwnPropertyNames(PluginRuntimeBridge.prototype).filter(
			(name) => name !== "constructor",
		);
		const tableMethods = new Set(pluginOperationRpcMethods());

		expect(rpcMethods).toContain("contentCreate");
		expect(rpcMethods.filter((name) => !tableMethods.has(name))).toEqual([]);
	});
});
