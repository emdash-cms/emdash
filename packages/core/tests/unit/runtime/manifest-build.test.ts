/**
 * Closes the bug class behind #776, #873, #876, #877.
 *
 * The earlier failure mode was a worker-isolate manifest cache: schema
 * mutations on isolate A weren't visible to warm sibling isolates until
 * they were recycled, producing the "Collection 'X' not found" coin flip
 * that all four issues described from a different angle.
 *
 * The runtime no longer caches the manifest. Every admin request rebuilds
 * it from the live database via two queries (`listCollectionsWithFields`),
 * deduplicated within the request by `requestCached`. This test pins the
 * "always fresh" contract by simulating two isolates as two `EmDashRuntime`
 * instances against the same database — a mutation through one is visible
 * through the other on the very next call.
 */

import type { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { generateManifest } from "../../../src/api/handlers/manifest.js";
import type { EmDashConfig } from "../../../src/astro/integration/runtime.js";
import type { Database } from "../../../src/database/types.js";
import { EmDashRuntime } from "../../../src/emdash-runtime.js";
import { setI18nConfig } from "../../../src/i18n/config.js";
import { definePlugin } from "../../../src/plugins/define-plugin.js";
import { createHookPipeline } from "../../../src/plugins/hooks.js";
import type { ResolvedPlugin } from "../../../src/plugins/types.js";
import { BlockTypeRegistry } from "../../../src/schema/block-type-registry.js";
import { SchemaRegistry } from "../../../src/schema/registry.js";
import { setupTestDatabase, teardownTestDatabase } from "../../utils/test-db.js";

const zodString = { _def: { typeName: "ZodString" } };
const zodNumber = { _def: { typeName: "ZodNumber" } };

const configCollections = {
	posts: {
		schema: {
			shape: {
				title: zodString,
				views: zodNumber,
			},
		},
		admin: {
			label: "Posts",
			labelSingular: "Post",
			supports: ["preview"],
		},
	},
	pages: {
		schema: {
			shape: {
				heading: zodString,
			},
		},
		admin: {
			label: "Pages",
			labelSingular: "Page",
			supports: [],
		},
	},
};

function buildRuntime(
	db: Kysely<Database>,
	config: EmDashConfig = {},
	configuredPlugins: ResolvedPlugin[] = [],
	sandboxEnabled = false,
): EmDashRuntime {
	const pipelineFactoryOptions = { db } as const;
	const hooks = createHookPipeline(configuredPlugins, pipelineFactoryOptions);
	const pipelineRef = { current: hooks };
	const runtimeDeps = {
		config,
		plugins: configuredPlugins,
		// eslint-disable-next-line typescript/no-explicit-any -- match RuntimeDependencies signature
		createDialect: (() => {
			throw new Error("createDialect not used in this test");
		}) as any,
		createStorage: null,
		sandboxEnabled,
		sandboxedPluginEntries: [],
		createSandboxRunner: null,
	};

	return new EmDashRuntime({
		db,
		storage: null,
		configuredPlugins,
		sandboxedPlugins: new Map(),
		sandboxedPluginEntries: [],
		hooks,
		enabledPlugins: new Set(configuredPlugins.map((plugin) => plugin.id)),
		pluginStates: new Map(),
		config,
		mediaProviders: new Map(),
		mediaProviderEntries: [],
		cronExecutor: null,
		cronScheduler: null,
		emailPipeline: null,
		allPipelinePlugins: [...configuredPlugins],
		pipelineFactoryOptions,
		runtimeDeps,
		pipelineRef,
	});
}

describe("generateManifest()", () => {
	let db: Kysely<Database>;

	beforeEach(async () => {
		db = await setupTestDatabase();
	});

	afterEach(async () => {
		await teardownTestDatabase(db);
	});

	it("merges runtime manual collections from the database with config collections", async () => {
		const registry = new SchemaRegistry(db);
		await registry.createCollection({
			slug: "currents",
			label: "Currents",
			labelSingular: "Current",
			source: "manual",
			supports: ["drafts", "preview"],
		});
		await registry.createField("currents", {
			slug: "title",
			label: "Title",
			type: "string",
			required: true,
		});
		await registry.createField("currents", {
			slug: "priority",
			label: "Priority",
			type: "integer",
		});

		const manifest = await generateManifest(configCollections, {}, { db });

		expect(Object.keys(manifest.collections).toSorted()).toEqual(["currents", "pages", "posts"]);
		expect(manifest.collections.currents).toMatchObject({
			label: "Currents",
			labelSingular: "Current",
			supports: ["drafts", "preview"],
		});
		expect(manifest.collections.currents?.fields.title).toMatchObject({
			kind: "string",
			label: "Title",
			required: true,
		});
		expect(manifest.collections.currents?.fields.priority).toMatchObject({
			kind: "number",
			label: "Priority",
			integer: true,
		});
		expect(manifest.collections.currents?.fields.title).not.toHaveProperty("integer");
	});

	it("publishes the sidebar icon and group for database collections", async () => {
		const registry = new SchemaRegistry(db);
		await registry.createCollection({
			slug: "calendar_entries",
			label: "Entries",
			icon: "calendar-blank",
			group: "Calendar",
		});
		await registry.createCollection({ slug: "team", label: "Team" });

		const manifest = await generateManifest({}, {}, { db });

		expect(manifest.collections.calendar_entries).toMatchObject({
			icon: "calendar-blank",
			group: "Calendar",
		});
		expect(manifest.collections.team).not.toHaveProperty("icon");
		expect(manifest.collections.team).not.toHaveProperty("group");
	});

	it("publishes the description of database collections that have one", async () => {
		const registry = new SchemaRegistry(db);
		await registry.createCollection({
			slug: "testimonials",
			label: "Testimonials",
			description: "Quotes from customers",
		});
		await registry.createCollection({ slug: "team", label: "Team" });

		const manifest = await generateManifest({}, {}, { db });

		expect(manifest.collections.testimonials?.description).toBe("Quotes from customers");
		expect(manifest.collections.team).not.toHaveProperty("description");
	});

	it("publishes the dashboard quick-action opt-out only when set", async () => {
		const registry = new SchemaRegistry(db);
		await registry.createCollection({
			slug: "sync_runs",
			label: "Sync runs",
			admin: { quickCreate: false },
		});
		await registry.createCollection({ slug: "team", label: "Team", admin: { listColumns: [] } });

		const manifest = await generateManifest({}, {}, { db });

		expect(manifest.collections.sync_runs?.quickCreate).toBe(false);
		expect(manifest.collections.team).not.toHaveProperty("quickCreate");
	});

	it("keeps config collection fields when the database has the same slug", async () => {
		const registry = new SchemaRegistry(db);
		await registry.createCollection({
			slug: "posts",
			label: "DB Posts",
			labelSingular: "DB Post",
			source: "manual",
		});
		await registry.createField("posts", { slug: "body", label: "Body", type: "text" });

		const manifest = await generateManifest({ posts: configCollections.posts }, {}, { db });

		expect(manifest.collections.posts?.label).toBe("Posts");
		expect(Object.keys(manifest.collections.posts?.fields ?? {}).toSorted()).toEqual([
			"title",
			"views",
		]);
		expect(manifest.collections.posts?.fields.body).toBeUndefined();
	});

	it("includes manual collections that have no fields", async () => {
		const registry = new SchemaRegistry(db);
		await registry.createCollection({
			slug: "links",
			label: "Links",
			labelSingular: "Link",
			source: "manual",
		});

		const manifest = await generateManifest({}, {}, { db });

		expect(manifest.collections.links).toBeDefined();
		expect(manifest.collections.links?.fields).toEqual({});
	});

	it("changes the hash when a manual collection is added", async () => {
		const registry = new SchemaRegistry(db);
		const before = await generateManifest(configCollections, {}, { db });

		await registry.createCollection({
			slug: "currents",
			label: "Currents",
			labelSingular: "Current",
			source: "manual",
		});

		const after = await generateManifest(configCollections, {}, { db });

		expect(after.hash).not.toBe(before.hash);
	});

	it("falls back to config collections when database collection loading fails", async () => {
		const failingDb = {
			selectFrom() {
				throw new Error("missing registry tables");
			},
		} as unknown as Kysely<Database>;

		const manifest = await generateManifest(configCollections, {}, { db: failingDb });

		expect(Object.keys(manifest.collections).toSorted()).toEqual(["pages", "posts"]);
		expect(manifest.collections.posts?.fields.title?.kind).toBe("string");
	});

	it("marks unknown database field types as unsupported", async () => {
		const registry = new SchemaRegistry(db);
		const collection = await registry.createCollection({
			slug: "imports",
			label: "Imports",
			labelSingular: "Import",
			source: "manual",
		});
		await db
			.insertInto("_emdash_fields")
			.values({
				id: "field_unknown_type",
				collection_id: collection.id,
				slug: "payload",
				label: "Payload",
				type: "unknown_plugin_type",
				column_type: "TEXT",
				required: 0,
				unique: 0,
				default_value: null,
				validation: null,
				widget: null,
				options: null,
				sort_order: 0,
			})
			.execute();

		const manifest = await generateManifest({}, {}, { db });

		expect(manifest.collections.imports?.fields.payload).toMatchObject({
			kind: "unsupported",
			label: "Payload",
			unsupportedType: {
				type: "unknown_plugin_type",
				path: "type",
			},
		});
	});

	it("omits the schema type for unsupported database fields and Zod-derived fields", async () => {
		const registry = new SchemaRegistry(db);
		const collection = await registry.createCollection({
			slug: "imports",
			label: "Imports",
			labelSingular: "Import",
			source: "manual",
		});
		await db
			.insertInto("_emdash_fields")
			.values({
				id: "field_unknown_type",
				collection_id: collection.id,
				slug: "payload",
				label: "Payload",
				type: "unknown_plugin_type",
				column_type: "TEXT",
				required: 0,
				unique: 0,
				default_value: null,
				validation: null,
				widget: null,
				options: null,
				sort_order: 0,
			})
			.execute();

		const manifest = await generateManifest(configCollections, {}, { db });

		expect(manifest.collections.imports?.fields.payload).not.toHaveProperty("type");
		expect(manifest.collections.posts?.fields.title).toMatchObject({ kind: "string" });
		expect(manifest.collections.posts?.fields.title).not.toHaveProperty("type");
	});

	it("includes retained block definitions and changes hash when their contract changes", async () => {
		const blocks = new BlockTypeRegistry(db);
		const registry = new SchemaRegistry(db);
		const hero = await blocks.createBlockType({
			slug: "hero",
			label: "Hero",
			fields: [{ slug: "heading", label: "Heading", type: "string", required: true }],
		});
		await registry.createCollection({ slug: "landing_pages", label: "Landing pages" });
		await registry.createField("landing_pages", {
			slug: "layout",
			label: "Layout",
			type: "blocks",
			validation: { allowedTypes: ["hero"] },
		});

		const before = await generateManifest({}, {}, { db });
		expect(before.collections.landing_pages?.fields.layout).toMatchObject({
			kind: "blocks",
			blockTypes: [
				{
					slug: "hero",
					currentVersion: 1,
					versions: [{ version: 1, active: true }],
				},
			],
		});
		expect(before.collections.landing_pages?.fields.layout?.blockTypeFingerprint).toMatch(
			/^blocks-field:v1:sha256:/,
		);

		await blocks.updateBlockType("hero", {
			expectedFingerprint: hero.versions[0]!.fingerprint,
			fields: [
				{ slug: "heading", label: "Heading", type: "string", required: true },
				{ slug: "eyebrow", label: "Eyebrow", type: "string" },
			],
		});
		const after = await generateManifest({}, {}, { db });
		expect(after.hash).not.toBe(before.hash);
	});
});

describe("EmDashRuntime.getManifest()", () => {
	let db: Kysely<Database>;

	beforeEach(async () => {
		setI18nConfig(null);
		db = await setupTestDatabase();
	});

	afterEach(async () => {
		setI18nConfig(null);
		vi.restoreAllMocks();
		await teardownTestDatabase(db);
	});

	it("keeps the hash when only a collection's description changes", async () => {
		const registry = new SchemaRegistry(db);
		await registry.createCollection({ slug: "posts", label: "Posts", description: "News" });
		const runtime = buildRuntime(db);
		const before = await runtime.getManifest();

		await registry.updateCollection("posts", { description: "Articles and news" });
		const after = await runtime.getManifest();

		expect(after.collections.posts?.description).toBe("Articles and news");
		expect(after.hash).toBe(before.hash);
	});

	it("reflects schema mutations immediately, with no cross-runtime cache", async () => {
		const registry = new SchemaRegistry(db);
		await registry.createCollection({
			slug: "posts",
			label: "Posts",
			labelSingular: "Post",
			source: "test",
		});

		const runtimeA = buildRuntime(db);
		const runtimeB = buildRuntime(db);

		const initialA = await runtimeA.getManifest();
		const initialB = await runtimeB.getManifest();
		expect(Object.keys(initialA.collections)).toEqual(["posts"]);
		expect(Object.keys(initialB.collections)).toEqual(["posts"]);

		// A schema mutation through any path (admin route, MCP, seed, direct
		// registry) is visible through every runtime instance on the next
		// `getManifest()` call. No invalidation step required.
		await registry.createCollection({
			slug: "pages",
			label: "Pages",
			labelSingular: "Page",
			source: "test",
		});

		const updatedA = await runtimeA.getManifest();
		const updatedB = await runtimeB.getManifest();
		expect(Object.keys(updatedA.collections).toSorted()).toEqual(["pages", "posts"]);
		expect(Object.keys(updatedB.collections).toSorted()).toEqual(["pages", "posts"]);
	});

	it("includes field definitions built via the two-query JOIN (one collection)", async () => {
		const registry = new SchemaRegistry(db);
		await registry.createCollection({
			slug: "posts",
			label: "Posts",
			labelSingular: "Post",
			source: "test",
		});
		await registry.createField("posts", { slug: "title", label: "Title", type: "string" });
		await registry.createField("posts", { slug: "body", label: "Body", type: "json" });

		const runtime = buildRuntime(db);
		const manifest = await runtime.getManifest();

		const posts = manifest.collections.posts;
		expect(posts).toBeDefined();
		expect(posts?.fields.title?.kind).toBe("string");
		expect(posts?.fields.body?.kind).toBe("json");
	});

	it("resolves each collection's editor layout with the taxonomies that apply to it", async () => {
		const registry = new SchemaRegistry(db);
		await registry.createCollection({ slug: "posts", label: "Posts" });
		await registry.createCollection({ slug: "notes", label: "Notes" });
		for (const [slug, type] of [
			["title", "string"],
			["excerpt", "text"],
			["content", "portableText"],
			["featured", "boolean"],
		] as const) {
			await registry.createField("posts", { slug, label: slug, type });
			await registry.createField("notes", { slug, label: slug, type });
		}
		await registry.updateCollection("posts", { editorLayout: { panel: ["featured"] } });

		const manifest = await buildRuntime(db).getManifest();

		expect(manifest.collections.posts?.resolvedEditorLayout).toEqual({
			title: "title",
			body: "content",
			header: ["terms", "title", "excerpt", "bylines", "publishedAt", "readingTime"],
			page: ["content"],
			panel: ["featured"],
			source: { header: "default", page: "default", panel: "explicit", body: "default" },
		});
		expect(manifest.collections.notes?.resolvedEditorLayout).toEqual({
			title: "title",
			body: "content",
			header: ["title", "excerpt", "bylines", "publishedAt", "readingTime"],
			page: ["content", "featured"],
			panel: [],
			source: { header: "default", page: "default", panel: "default", body: "default" },
		});
	});

	it("reports each field's schema type, telling slug from string", async () => {
		const registry = new SchemaRegistry(db);
		await registry.createCollection({
			slug: "posts",
			label: "Posts",
			labelSingular: "Post",
			source: "test",
		});
		await registry.createField("posts", { slug: "title", label: "Title", type: "string" });
		await registry.createField("posts", { slug: "handle", label: "Handle", type: "slug" });
		await registry.createField("posts", { slug: "excerpt", label: "Excerpt", type: "text" });
		await registry.createField("posts", { slug: "rank", label: "Rank", type: "integer" });

		const fields = (await buildRuntime(db).getManifest()).collections.posts?.fields;

		expect(fields?.title).toMatchObject({ kind: "string", type: "string" });
		expect(fields?.handle).toMatchObject({ kind: "string", type: "slug" });
		expect(fields?.excerpt).toMatchObject({ kind: "richText", type: "text" });
		expect(fields?.rank).toMatchObject({ kind: "number", type: "integer" });
	});

	it("forwards declared validation on every field type", async () => {
		const registry = new SchemaRegistry(db);
		await registry.createCollection({
			slug: "posts",
			label: "Posts",
			labelSingular: "Post",
			source: "test",
		});
		await registry.createField("posts", {
			slug: "title",
			label: "Title",
			type: "string",
			validation: { minLength: 3, maxLength: 80 },
		});
		await registry.createField("posts", {
			slug: "excerpt",
			label: "Excerpt",
			type: "text",
			validation: { maxLength: 160 },
		});
		await registry.createField("posts", {
			slug: "reading_minutes",
			label: "Reading minutes",
			type: "integer",
			validation: { min: 1, max: 60 },
		});
		await registry.createField("posts", { slug: "subtitle", label: "Subtitle", type: "string" });

		const runtime = buildRuntime(db);
		const fields = (await runtime.getManifest()).collections.posts?.fields;

		expect(fields?.title?.validation).toEqual({ minLength: 3, maxLength: 80 });
		expect(fields?.excerpt?.validation).toEqual({ maxLength: 160 });
		expect(fields?.reading_minutes?.validation).toEqual({ min: 1, max: 60 });
		expect(fields?.subtitle?.validation).toBeUndefined();
	});

	it("forwards each field's default value, including false and 0", async () => {
		const registry = new SchemaRegistry(db);
		await registry.createCollection({
			slug: "posts",
			label: "Posts",
			labelSingular: "Post",
			source: "test",
		});
		await registry.createField("posts", {
			slug: "featured",
			label: "Featured",
			type: "boolean",
			defaultValue: true,
		});
		await registry.createField("posts", {
			slug: "pinned",
			label: "Pinned",
			type: "boolean",
			defaultValue: false,
		});
		await registry.createField("posts", {
			slug: "priority",
			label: "Priority",
			type: "number",
			defaultValue: 0,
		});
		await registry.createField("posts", {
			slug: "color",
			label: "Color",
			type: "select",
			validation: { options: ["red", "blue"] },
			defaultValue: "blue",
		});
		await registry.createField("posts", { slug: "subtitle", label: "Subtitle", type: "string" });

		const runtime = buildRuntime(db);
		const fields = (await runtime.getManifest()).collections.posts?.fields;

		expect(fields?.featured?.defaultValue).toBe(true);
		expect(fields?.pinned?.defaultValue).toBe(false);
		expect(fields?.priority?.defaultValue).toBe(0);
		expect(fields?.color?.defaultValue).toBe("blue");
		expect(fields?.subtitle).not.toHaveProperty("defaultValue");
	});

	it("reports the implicit English content locale when i18n is not configured", async () => {
		const runtime = buildRuntime(db);

		const manifest = await runtime.getManifest();

		expect(manifest.contentLocale).toEqual({ defaultLocale: "en", implicit: true });
	});

	it("reports whether the plugin sandbox is enabled", async () => {
		expect((await buildRuntime(db).getManifest()).sandboxEnabled).toBe(false);
		expect((await buildRuntime(db, {}, [], true).getManifest()).sandboxEnabled).toBe(true);
	});

	it("exposes configured saved-entry panels and actions to the admin", async () => {
		const plugin = definePlugin({
			id: "content-guard",
			version: "1.0.0",
			capabilities: ["admin.editor-draft:read", "admin.editor-draft:patch"],
			routes: {
				health: { permission: "content:edit_own", handler: async () => ({ blocks: [] }) },
				repair: { permission: "content:edit_own", handler: async () => ({ refresh: true }) },
			},
			admin: {
				editorPanels: [
					{
						id: "health",
						title: "Health",
						route: "health",
						collections: ["posts"],
						draft: { read: { translatable: true }, patch: { fields: ["title"] } },
					},
				],
				editorActions: [{ id: "repair", label: "Repair", route: "repair", placement: "overflow" }],
			},
		});
		const runtime = buildRuntime(db, {}, [plugin]);

		expect((await runtime.getManifest()).plugins["content-guard"]).toMatchObject({
			adminMode: "blocks",
			editorPanels: [
				{
					id: "health",
					route: "health",
					draft: { read: { translatable: true }, patch: { fields: ["title"] } },
				},
			],
			editorActions: [{ id: "repair", route: "repair", placement: "overflow" }],
		});
	});

	it("keeps the admin manifest available with a safe registry configuration diagnostic", async () => {
		const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
		const runtime = buildRuntime(db, {
			registry: { aggregatorUrl: "not a URL" },
		});

		const manifest = await runtime.getManifest();

		expect(manifest.registry).toBeUndefined();
		expect(manifest.registryConfigurationError).toEqual({
			code: "REGISTRY_AGGREGATOR_URL_INVALID",
			field: "registry.aggregatorUrl",
		});
		expect(log).toHaveBeenCalledWith(
			"EmDash registry configuration error in registry.aggregatorUrl (REGISTRY_AGGREGATOR_URL_INVALID)",
		);
	});

	it("reports the configured content default independently of admin language", async () => {
		setI18nConfig({ defaultLocale: "ja", locales: ["ja", "en"] });
		const runtime = buildRuntime(db);

		const manifest = await runtime.getManifest();

		expect(manifest.contentLocale).toEqual({ defaultLocale: "ja", implicit: false });
	});

	it("exposes locale-prefix routing to the admin", async () => {
		setI18nConfig({
			defaultLocale: "en",
			locales: ["en", "pl"],
			prefixDefaultLocale: true,
		});
		const runtime = buildRuntime(db);

		const manifest = await runtime.getManifest();

		expect(manifest.i18n).toEqual({
			defaultLocale: "en",
			locales: ["en", "pl"],
			prefixDefaultLocale: true,
		});
	});

	it("includes field definitions for many collections in two queries flat", async () => {
		const registry = new SchemaRegistry(db);
		for (let i = 0; i < 5; i++) {
			await registry.createCollection({
				slug: `coll_${i}`,
				label: `Coll ${i}`,
				labelSingular: `Coll ${i}`,
				source: "test",
			});
			await registry.createField(`coll_${i}`, {
				slug: "title",
				label: "Title",
				type: "string",
			});
		}

		const runtime = buildRuntime(db);
		const manifest = await runtime.getManifest();

		expect(Object.keys(manifest.collections).toSorted()).toEqual([
			"coll_0",
			"coll_1",
			"coll_2",
			"coll_3",
			"coll_4",
		]);
		for (let i = 0; i < 5; i++) {
			expect(manifest.collections[`coll_${i}`]?.fields.title?.kind).toBe("string");
		}
	});

	it("includes taxonomy locale identity for admin-side normalization", async () => {
		const runtime = buildRuntime(db);
		const manifest = await runtime.getManifest();
		const category = manifest.taxonomies.find((taxonomy) => taxonomy.name === "category");

		expect(category).toMatchObject({
			id: expect.any(String),
			locale: "en",
			translationGroup: expect.any(String),
		});
		expect(category?.translationGroup).toBe(category?.id);
	});

	it("publishes only supported, existing list columns and caps them at four", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
		const registry = new SchemaRegistry(db);
		await registry.createCollection({
			slug: "tickets",
			label: "Tickets",
			admin: {
				listColumns: [
					"ticket_number",
					"ticket_number",
					"details",
					"missing",
					"priority",
					"urgent",
					"queue",
					"opened_at",
				],
			},
		});
		await registry.createField("tickets", {
			slug: "ticket_number",
			label: "Ticket number",
			type: "string",
		});
		await registry.createField("tickets", {
			slug: "details",
			label: "Details",
			type: "json",
		});
		await registry.createField("tickets", {
			slug: "priority",
			label: "Priority",
			type: "select",
		});
		await registry.createField("tickets", {
			slug: "urgent",
			label: "Urgent",
			type: "boolean",
		});
		await registry.createField("tickets", {
			slug: "queue",
			label: "Queue",
			type: "string",
		});
		await registry.createField("tickets", {
			slug: "opened_at",
			label: "Opened",
			type: "datetime",
		});

		const runtime = buildRuntime(db);
		const manifest = await runtime.getManifest();

		expect(manifest.collections.tickets?.listColumns).toEqual([
			"ticket_number",
			"priority",
			"urgent",
			"queue",
		]);
		expect(warn).toHaveBeenCalledTimes(3);
	});
});
