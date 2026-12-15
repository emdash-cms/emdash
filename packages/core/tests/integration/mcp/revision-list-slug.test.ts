import { Role } from "@emdash-cms/auth";
import type { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { ContentRepository } from "../../../src/database/repositories/content.js";
import { RevisionRepository } from "../../../src/database/repositories/revision.js";
import type { Database } from "../../../src/database/types.js";
import { SchemaRegistry } from "../../../src/schema/registry.js";
import { connectMcpHarness, extractJson, type McpHarness } from "../../utils/mcp-runtime.js";
import { setupTestDatabase, teardownTestDatabase } from "../../utils/test-db.js";

const USER_ID = "revision-list-mcp-user";

describe("MCP revision_list resolves slugs", () => {
	let db: Kysely<Database>;
	let harness: McpHarness;
	let entries: { en: string; fr: string };

	beforeEach(async () => {
		db = await setupTestDatabase();
		const registry = new SchemaRegistry(db);
		await registry.createCollection({
			slug: "post",
			label: "Posts",
			supports: ["drafts", "revisions"],
		});
		await registry.createField("post", { slug: "title", label: "Title", type: "string" });
		harness = await connectMcpHarness({ db, userId: USER_ID, userRole: Role.ADMIN });

		const content = new ContentRepository(db);
		const revisions = new RevisionRepository(db);
		const en = await content.create({
			type: "post",
			slug: "same-slug",
			locale: "en",
			data: { title: "English" },
		});
		const fr = await content.create({
			type: "post",
			slug: "same-slug",
			locale: "fr",
			translationOf: en.id,
			data: { title: "French" },
		});
		entries = { en: en.id, fr: fr.id };
		await revisions.create({
			collection: "post",
			entryId: en.id,
			data: { title: "English revision" },
		});
		await revisions.create({
			collection: "post",
			entryId: fr.id,
			data: { title: "French revision" },
		});
	});

	afterEach(async () => {
		await harness.cleanup();
		await teardownTestDatabase(db);
	});

	function items(result: { content?: unknown }) {
		return extractJson<{ items: Array<{ entryId: string }> }>(result).items;
	}

	it("returns the same history by slug and ID and forwards locale", async () => {
		const byId = await harness.client.callTool({
			name: "revision_list",
			arguments: { collection: "post", id: entries.en },
		});
		const bySlug = await harness.client.callTool({
			name: "revision_list",
			arguments: { collection: "post", id: "same-slug", locale: "en" },
		});
		const byFrenchSlug = await harness.client.callTool({
			name: "revision_list",
			arguments: { collection: "post", id: "same-slug", locale: "fr" },
		});

		expect(byId.isError).toBeFalsy();
		expect(items(byId).map((item) => item.entryId)).toEqual([entries.en]);
		expect(items(bySlug)).toEqual(items(byId));
		expect(items(byFrenchSlug).map((item) => item.entryId)).toEqual([entries.fr]);
	});

	it("reports missing content as an MCP error", async () => {
		for (const args of [
			{ collection: "post", id: "does-not-exist" },
			{ collection: "page", id: entries.en },
			{ collection: "missing", id: entries.en },
		]) {
			const result = await harness.client.callTool({ name: "revision_list", arguments: args });
			expect(result.isError).toBe(true);
		}
	});
});
