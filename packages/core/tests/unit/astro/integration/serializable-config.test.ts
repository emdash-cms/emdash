import { describe, expect, it, vi } from "vitest";

const { virtualConfig } = vi.hoisted(() => ({ virtualConfig: {} as Record<string, unknown> }));
vi.mock("virtual:emdash/config", () => ({ default: virtualConfig }));

import { buildSerializableConfig, emdash } from "../../../../src/astro/integration/index.js";
import { GET as getAuthorizationServer } from "../../../../src/astro/routes/api/well-known/oauth-authorization-server.js";
import { GET as getProtectedResource } from "../../../../src/astro/routes/api/well-known/oauth-protected-resource.js";

describe("buildSerializableConfig", () => {
	it.each([getAuthorizationServer, getProtectedResource])(
		"keeps anonymous discovery from advertising disabled MCP plugins",
		async (handler) => {
			Object.assign(virtualConfig, buildSerializableConfig({ mcp: false }));
			try {
				const context = {
					url: new URL("https://example.com/.well-known/discovery"),
					locals: {
						emdash: {
							getEnabledPluginMcpTools: async () => [{ pluginId: "calendar" }],
						},
					},
				} as unknown as Parameters<typeof handler>[0];
				const response = await handler(context);
				const body = (await response.json()) as { scopes_supported: string[] };
				expect(body.scopes_supported).toContain("content:read");
				expect(body.scopes_supported).not.toContain("mcp:tools:calendar");
			} finally {
				for (const key of Object.keys(virtualConfig)) delete virtualConfig[key];
			}
		},
	);

	it("passes the update-check opt-out to the runtime config", () => {
		expect(buildSerializableConfig({ updateCheck: false }).updateCheck).toBe(false);
	});

	it("passes the generator opt-out to the runtime config", () => {
		expect(buildSerializableConfig({ generator: false }).generator).toBe(false);
	});

	it("passes the 404 log opt-out to the runtime config", () => {
		expect(buildSerializableConfig({ notFoundLog: false }).notFoundLog).toBe(false);
	});
});

describe("updateCheck option", () => {
	it("rejects an invalid minimum release age during integration setup", () => {
		expect(() => emdash({ updateCheck: { minimumReleaseAge: "soon" } })).toThrow(
			/updateCheck\.minimumReleaseAge.*soon/,
		);
		expect(() => emdash({ updateCheck: { minimumReleaseAge: "48h" } })).not.toThrow();
	});
});
