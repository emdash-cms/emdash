import { exports as workerExports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

declare global {
	namespace Cloudflare {
		interface GlobalProps {
			mainModule: typeof import("./fixtures/plugin-storage-worker.js");
		}
	}
}

type UntypedBridge = Record<string, (...args: unknown[]) => PromiseLike<unknown>>;

// The same stub a sandboxed plugin holds as `env.BRIDGE`.
function bridge(): UntypedBridge {
	return workerExports.PluginBridge({
		props: {
			pluginId: "rpc-surface",
			pluginVersion: "1.0.0",
			capabilities: [],
			allowedHosts: [],
			storageCollections: [],
		},
	}) as unknown as UntypedBridge;
}

// RPC promises are callable; assertion libraries must receive a native promise.
async function awaitRpc<T>(result: PromiseLike<T>): Promise<T> {
	return await result;
}

describe("PluginBridge RPC surface", () => {
	it.each([
		"contentAccess",
		"getMediaStorageCallback",
		"requireContentActions",
		"getTaxonomyWriteAccess",
		"getSettingsAccess",
		"db",
	])("does not serve the internal helper %s over RPC", async (helper) => {
		await expect(awaitRpc(bridge()[helper]!())).rejects.toThrow(
			/The RPC receiver does not implement/,
		);
	});

	it("still enforces capabilities on the methods it serves", async () => {
		await expect(awaitRpc(bridge().contentTranslations!("posts", "entry"))).rejects.toThrow(
			"Missing capability: content:read",
		);
		await expect(awaitRpc(bridge().schemaListCollections!())).rejects.toThrow(
			"Missing capability: schema:read",
		);
	});
});
