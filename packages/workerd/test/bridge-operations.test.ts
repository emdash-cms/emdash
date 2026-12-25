import { normalizePluginCapabilities } from "emdash";
import { PLUGIN_OPERATIONS } from "emdash/internal/plugins/operations";
import { Kysely, SqliteDialect } from "kysely";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { NodeSqliteCompatDatabase as Database } from "../../core/src/db/node-sqlite-compat.js";
import { createBridgeHandler } from "../src/sandbox/bridge-handler.js";

const ALL_CAPABILITIES = [
	...new Set(
		Object.values(PLUGIN_OPERATIONS).flatMap(({ capability }) =>
			capability === null ? [] : [capability],
		),
	),
	"network:request:unrestricted",
];

const OPERATIONS = Object.entries(PLUGIN_OPERATIONS).map(([operation, { capability }]) => ({
	operation,
	capability,
}));

const GATED_OPERATIONS = OPERATIONS.filter(
	(entry): entry is { operation: string; capability: string } => entry.capability !== null,
);

const UNGATED_OPERATIONS = OPERATIONS.filter(({ capability }) => capability === null);

function grantedWithout(capability: string): string[] {
	return ALL_CAPABILITIES.filter(
		(granted) => !normalizePluginCapabilities([granted]).includes(capability),
	);
}

describe("bridge handler operation capabilities", () => {
	let db: Kysely<any>;
	let sqlite: Database;

	beforeEach(() => {
		sqlite = new Database(":memory:");
		db = new Kysely<any>({ dialect: new SqliteDialect({ database: sqlite }) });
	});

	afterEach(async () => {
		await db.destroy();
	});

	async function call(capabilities: string[], method: string) {
		const handler = createBridgeHandler({
			pluginId: "operation-capabilities",
			version: "1.0.0",
			capabilities,
			allowedHosts: [],
			storageCollections: [],
			db,
			emailSend: () => null,
		});
		const response = await handler(
			new Request(`http://bridge/${method}`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: "{}",
			}),
		);
		return (await response.json()) as { result?: unknown; error?: unknown };
	}

	it.each(GATED_OPERATIONS)(
		"refuses $operation without $capability",
		async ({ operation, capability }) => {
			expect(await call(grantedWithout(capability), operation)).toEqual({
				error: `Missing capability: ${capability}`,
			});
		},
	);

	it.each(UNGATED_OPERATIONS)("does not gate $operation on a capability", async ({ operation }) => {
		const reply = await call([], operation);
		expect(JSON.stringify(reply)).not.toMatch(/Missing capability|Unknown bridge method/);
	});

	it.each(GATED_OPERATIONS)(
		"dispatches $operation for a plugin holding $capability",
		async ({ operation, capability }) => {
			const reply = await call([capability], operation);
			expect(JSON.stringify(reply)).not.toMatch(/Missing capability|Unknown bridge method/);
		},
	);

	it.each(["content/nope", "constructor", "__proto__", ""])(
		"refuses %j as an unknown bridge method",
		async (method) => {
			expect(await call(ALL_CAPABILITIES, method)).toEqual({
				error: `Unknown bridge method: ${method}`,
			});
		},
	);
});
