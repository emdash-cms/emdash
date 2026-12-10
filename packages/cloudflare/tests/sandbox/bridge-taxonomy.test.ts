/**
 * Tests for the PluginBridge taxonomy and byline methods: capability
 * enforcement and the runtime callbacks for taxonomy writes. Read results are
 * covered by the plugin operation conformance suite.
 */

import { describe, expect, it, vi } from "vitest";

// PluginBridge extends WorkerEntrypoint from cloudflare:workers, which is
// not importable under plain vitest. Substitute a minimal base class that
// stores ctx/env the way the runtime does.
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

import { PluginBridge, setTaxonomyWriteCallback } from "../../src/sandbox/bridge.js";

type Row = Record<string, unknown>;

interface RecordedQuery {
	sql: string;
	params: unknown[];
}

/** Minimal fake D1Database: records SQL + bound params, returns canned rows. */
function fakeD1(rows: Row[], recorded: RecordedQuery[]) {
	return {
		prepare(sql: string) {
			const statement = {
				params: [] as unknown[],
				bind(...args: unknown[]) {
					statement.params = args;
					return statement;
				},
				async all() {
					recorded.push({ sql, params: statement.params });
					return { results: rows };
				},
				async first() {
					recorded.push({ sql, params: statement.params });
					return rows[0] ?? null;
				},
				async run() {
					recorded.push({ sql, params: statement.params });
					return { meta: { changes: 0 } };
				},
			};
			return statement;
		},
	};
}

function makeBridge(capabilities: string[], rows: Row[] = [], taxonomyWriteRuntimeId?: string) {
	const recorded: RecordedQuery[] = [];
	const ctx = {
		props: {
			pluginId: "test-plugin",
			pluginVersion: "1.0.0",
			capabilities,
			allowedHosts: [],
			storageCollections: [],
			taxonomyWriteRuntimeId,
		},
	};
	const env = { DB: fakeD1(rows, recorded) };
	// eslint-disable-next-line typescript/no-unsafe-type-assertion -- fake ctx/env stand in for the Workers runtime injections
	const bridge = new PluginBridge(ctx as never, env as never);
	return { bridge, recorded };
}

const TERM_ROW: Row = {
	id: "term-1",
	name: "category",
	slug: "news",
	label: "News",
	parent_id: null,
	data: '{"color":"red"}',
	locale: "en",
	translation_group: "tg-1",
};

describe("PluginBridge taxonomy methods — capability enforcement", () => {
	it("rejects all three methods without taxonomies:read", async () => {
		// content:read must not grant taxonomy access.
		const { bridge } = makeBridge(["content:read"]);
		await expect(bridge.taxonomyList()).rejects.toThrow(/taxonomies:read/);
		await expect(bridge.taxonomyTerms("category")).rejects.toThrow(/taxonomies:read/);
		await expect(bridge.taxonomyEntryTerms("posts", "p1")).rejects.toThrow(/taxonomies:read/);
	});

	it("routes writes through the runtime callback and denies read-only plugins", async () => {
		const createTerm = vi.fn(async () => ({
			id: "term-2",
			taxonomy: "category",
			slug: "reviews",
			label: "Reviews",
			parentId: null,
			data: null,
			locale: "en",
			translationGroup: "term-2",
		}));
		const addEntryTerms = vi.fn(async () => []);
		const removeEntryTerms = vi.fn(async () => []);
		setTaxonomyWriteCallback("writer", {
			getAll: vi.fn(async () => []),
			getTerms: vi.fn(async () => []),
			getEntryTerms: vi.fn(async () => []),
			createTerm,
			addEntryTerms,
			removeEntryTerms,
		});

		const reader = makeBridge(["taxonomies:read"]).bridge;
		await expect(reader.taxonomyCreateTerm("category", { label: "Reviews" })).rejects.toThrow(
			/taxonomies:write/,
		);

		const writer = makeBridge(["taxonomies:read", "taxonomies:write"], [], "writer").bridge;
		await writer.taxonomyCreateTerm("category", { label: "Reviews" });
		await writer.taxonomyAddEntryTerms("posts", "post-1", "category", ["term-2"]);
		await writer.taxonomyRemoveEntryTerms("posts", "post-1", "category", ["term-2"]);

		expect(createTerm).toHaveBeenCalledWith("category", { label: "Reviews" });
		expect(addEntryTerms).toHaveBeenCalledWith("posts", "post-1", "category", ["term-2"]);
		expect(removeEntryTerms).toHaveBeenCalledWith("posts", "post-1", "category", ["term-2"]);
		setTaxonomyWriteCallback("writer", null);
	});

	it("isolates taxonomy callbacks by runner and removes terminated callbacks", async () => {
		const firstCreate = vi.fn(async () => TERM_ROW as never);
		const secondCreate = vi.fn(async () => TERM_ROW as never);
		const access = (createTerm: typeof firstCreate) => ({
			getAll: vi.fn(async () => []),
			getTerms: vi.fn(async () => []),
			getEntryTerms: vi.fn(async () => []),
			createTerm,
			addEntryTerms: vi.fn(async () => []),
			removeEntryTerms: vi.fn(async () => []),
		});
		setTaxonomyWriteCallback("first", access(firstCreate));
		setTaxonomyWriteCallback("second", access(secondCreate));

		const first = makeBridge(["taxonomies:write"], [], "first").bridge;
		const second = makeBridge(["taxonomies:write"], [], "second").bridge;
		await first.taxonomyCreateTerm("category", { label: "First" });
		await second.taxonomyCreateTerm("category", { label: "Second" });

		expect(firstCreate).toHaveBeenCalledOnce();
		expect(secondCreate).toHaveBeenCalledOnce();
		setTaxonomyWriteCallback("first", null);
		await expect(first.taxonomyCreateTerm("category", { label: "Missing" })).rejects.toThrow(
			"Taxonomy mutations are not available",
		);
		setTaxonomyWriteCallback("second", null);
	});
});

describe("PluginBridge content discovery capability enforcement", () => {
	it("denies schema and revision history independently", async () => {
		const { bridge } = makeBridge(["content:read"]);
		await expect(bridge.schemaListCollections()).rejects.toThrow(/schema:read/);
		await expect(bridge.contentListRevisions("posts", "post-1")).rejects.toThrow(
			/content:revisions:read/,
		);
	});
});

describe("PluginBridge byline capability enforcement", () => {
	it("rejects every byline method without bylines:read", async () => {
		const { bridge, recorded } = makeBridge(["content:read", "users:read"]);
		await expect(bridge.bylineGet("b1")).rejects.toThrow(/bylines:read/);
		await expect(bridge.bylineList()).rejects.toThrow(/bylines:read/);
		await expect(bridge.bylineEntriesBylines("posts", ["p1"])).rejects.toThrow(/bylines:read/);
		expect(recorded).toEqual([]);
	});

	it("rejects invalid collection names and entry ID lists before querying", async () => {
		const { bridge, recorded } = makeBridge(["bylines:read"]);
		await expect(bridge.bylineEntriesBylines("posts; --", ["p1"])).rejects.toThrow(
			/Invalid collection name/,
		);
		await expect(
			// eslint-disable-next-line typescript/no-unsafe-type-assertion -- RPC callers are untyped
			bridge.bylineEntriesBylines("posts", [1] as unknown as string[]),
		).rejects.toThrow(/entryIds must be an array of strings/);
		expect(recorded).toEqual([]);
	});
});
