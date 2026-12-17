import { randomUUID } from "node:crypto";

import { SqliteDialect } from "kysely";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { NodeSqliteCompatDatabase as Database } from "#node-sqlite";

import { ContentRepository } from "../../../src/database/repositories/content.js";
import { EmDashRuntime } from "../../../src/emdash-runtime.js";
import { definePlugin } from "../../../src/plugins/define-plugin.js";
import { SchemaRegistry } from "../../../src/schema/registry.js";

async function createRuntime(): Promise<EmDashRuntime> {
	const sqlite = new Database(":memory:");
	return EmDashRuntime.create({
		config: {
			database: {
				entrypoint: `test-before-save-slug-${randomUUID()}`,
				config: {},
				type: "sqlite",
			},
		},
		createDialect: () => new SqliteDialect({ database: sqlite }),
		createStorage: null,
		plugins: [
			definePlugin({
				id: "slug-from-title",
				version: "1.0.0",
				capabilities: ["content:write"],
				hooks: {
					"content:beforeSave": async ({ content }) => {
						if (typeof content.title !== "string") return;
						return { ...content, slug: content.title.toLowerCase().replaceAll(" ", "-") };
					},
				},
			}),
		],
		sandboxEnabled: false,
		sandboxedPluginEntries: [],
		createSandboxRunner: null,
	});
}

describe("content:beforeSave slug", () => {
	let runtime: EmDashRuntime;
	let repo: ContentRepository;

	beforeEach(async () => {
		runtime = await createRuntime();
		const registry = new SchemaRegistry(runtime.db);
		for (const [slug, supports] of [
			["plain", []],
			["drafted", ["drafts", "revisions"]],
		] as const) {
			await registry.createCollection({ slug, label: slug, supports: [...supports] });
			await registry.createField(slug, { slug: "title", label: "Title", type: "string" });
		}
		repo = new ContentRepository(runtime.db);
	});

	afterEach(async () => {
		await runtime?.stopCron();
	});

	it("stores the returned slug on create", async () => {
		const created = await runtime.handleContentCreate("plain", {
			data: { title: "First Post" },
			slug: "requested",
		});
		expect(created.success).toBe(true);
		if (!created.success) return;
		expect((await repo.findById("plain", created.data.item.id))?.slug).toBe("first-post");
	});

	it("stores the returned slug on update in a collection without revisions", async () => {
		const created = await runtime.handleContentCreate("plain", { data: { title: "First" } });
		if (!created.success) throw new Error("create failed");
		const updated = await runtime.handleContentUpdate("plain", created.data.item.id, {
			data: { title: "Second Title" },
		});
		expect(updated.success).toBe(true);
		expect((await repo.findById("plain", created.data.item.id))?.slug).toBe("second-title");
	});

	it("puts the returned slug in the draft and publishes it as the live slug", async () => {
		const created = await runtime.handleContentCreate("drafted", { data: { title: "First" } });
		if (!created.success) throw new Error("create failed");
		const id = created.data.item.id;
		const published = await runtime.handleContentPublish("drafted", id);
		expect(published.success).toBe(true);

		const updated = await runtime.handleContentUpdate("drafted", id, {
			data: { title: "Draft Title" },
		});
		expect(updated.success).toBe(true);
		expect((await repo.findById("drafted", id))?.slug).toBe("first");

		const republished = await runtime.handleContentPublish("drafted", id);
		expect(republished.success).toBe(true);
		expect((await repo.findById("drafted", id))?.slug).toBe("draft-title");
	});
});
