import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { createMcpServer } from "../../../src/mcp/server.js";

// Exercise schema conversion through the SDK, not just Zod's local converter:
// the SDK can resolve a different Zod version in a consumer's dependency tree.
describe("MCP tools/list schema conversion", () => {
	it("lists core tools and plugin record input/output schemas without a JSON-RPC error", async () => {
		const server = createMcpServer([
			{
				pluginId: "@acme/metadata",
				name: "inspect",
				description: "Inspect metadata",
				route: "inspect",
				permission: "content:read",
				destructive: false,
				inputSchema: z.object({ metadata: z.record(z.string(), z.unknown()) }),
				outputSchema: z.object({ counts: z.record(z.string(), z.number()) }),
			},
		]);
		const client = new Client({ name: "schema-conversion-test", version: "1.0.0" });
		const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
		try {
			await server.connect(serverTransport);
			await client.connect(clientTransport);
			const { tools } = await client.listTools();
			const names = tools.map((tool) => tool.name);
			expect(new Set(names).size).toBe(names.length);
			expect(names).toEqual(
				expect.arrayContaining(["content_create", "content_update", "schema_list_collections"]),
			);
			for (const tool of tools) {
				expect(tool.inputSchema.type, tool.name).toBe("object");
			}
			expect(tools.find((tool) => tool.name === "content_create")?.inputSchema).toMatchObject({
				required: expect.arrayContaining(["collection", "data"]),
				properties: { data: { type: "object", additionalProperties: {} } },
			});
			expect(tools.find((tool) => tool.name === "acme__metadata__inspect")).toMatchObject({
				inputSchema: {
					type: "object",
					required: ["metadata"],
					properties: { metadata: { type: "object", additionalProperties: {} } },
				},
				outputSchema: {
					type: "object",
					required: ["counts"],
					properties: { counts: { type: "object", additionalProperties: { type: "number" } } },
				},
			});
		} finally {
			await client.close();
			await server.close();
		}
	});
});
