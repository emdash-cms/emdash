/**
 * Chrome write routes (settings, menus, taxonomies, widget-areas) must purge
 * their Workers edge-cache tags after a successful mutation.
 */

import { Role } from "@emdash-cms/auth";
import { ulid } from "ulidx";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("virtual:emdash/wait-until", () => ({ waitUntil: undefined }), { virtual: true });

import { handleMenuCreate, handleMenuItemCreate } from "../../../src/api/handlers/menus.js";
import { handleTaxonomyCreate, handleTermCreate } from "../../../src/api/handlers/taxonomies.js";
import {
	DELETE as deleteMenu,
	PUT as putMenu,
} from "../../../src/astro/routes/api/menus/[name].js";
import { POST as postMenuItem } from "../../../src/astro/routes/api/menus/[name]/items.js";
import {
	DELETE as deleteMenuItem,
	PUT as putMenuItem,
} from "../../../src/astro/routes/api/menus/[name]/items/[id].js";
import { POST as reorderMenuItems } from "../../../src/astro/routes/api/menus/[name]/reorder.js";
import { POST as postMenus } from "../../../src/astro/routes/api/menus/index.js";
import { POST as postSettings } from "../../../src/astro/routes/api/settings.js";
import {
	DELETE as deleteTaxonomy,
	PUT as putTaxonomy,
} from "../../../src/astro/routes/api/taxonomies/[name].js";
import { POST as reorderTerms } from "../../../src/astro/routes/api/taxonomies/[name]/reorder.js";
import {
	DELETE as deleteTerm,
	PUT as putTerm,
} from "../../../src/astro/routes/api/taxonomies/[name]/terms/[slug].js";
import { POST as postTerms } from "../../../src/astro/routes/api/taxonomies/[name]/terms/index.js";
import { POST as postTaxonomies } from "../../../src/astro/routes/api/taxonomies/index.js";
import { DELETE as deleteWidgetArea } from "../../../src/astro/routes/api/widget-areas/[name].js";
import { POST as reorderWidgets } from "../../../src/astro/routes/api/widget-areas/[name]/reorder.js";
import { POST as postWidgets } from "../../../src/astro/routes/api/widget-areas/[name]/widgets.js";
import {
	DELETE as deleteWidget,
	PUT as putWidget,
} from "../../../src/astro/routes/api/widget-areas/[name]/widgets/[id].js";
import { POST as postWidgetAreas } from "../../../src/astro/routes/api/widget-areas/index.js";
import { waitForDeferredTasks } from "../../../src/deferred-tasks.js";
import {
	__setObjectCacheBackendForTests,
	CacheNamespace,
	cachedQuery,
} from "../../../src/object-cache/index.js";
import { setupTestDatabase, teardownTestDatabase } from "../../utils/test-db.js";

describe("Chrome write routes — edge cache invalidation", () => {
	let db: Awaited<ReturnType<typeof setupTestDatabase>>;

	const admin = { id: "user-1", role: Role.ADMIN };

	function makeContext<const P extends Record<string, string>>(params: P) {
		const invalidate = vi.fn().mockResolvedValue(undefined);
		return {
			locals: { emdash: { db, storage: null }, user: admin },
			params,
			cache: { enabled: true, invalidate },
			invalidate,
		};
	}

	async function makeRequest(method: string, body: unknown, url = "http://localhost/") {
		return new Request(url, {
			method,
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(body),
		});
	}

	beforeEach(async () => {
		db = await setupTestDatabase();
	});

	afterEach(async () => {
		vi.restoreAllMocks();
		await teardownTestDatabase(db);
	});

	describe("settings", () => {
		it("invalidates emdash:settings on update", async () => {
			const { cache, invalidate } = makeContext({});
			const request = await makeRequest("POST", { title: "New title" });

			const response = await postSettings({
				request,
				locals: { emdash: { db, storage: null }, user: admin },
				cache,
			} as Parameters<typeof postSettings>[0]);

			expect(response.status).toBe(200);
			expect(invalidate).toHaveBeenCalledTimes(1);
			expect(invalidate).toHaveBeenCalledWith({ tags: ["emdash:settings"] });
		});
	});

	describe("menus", () => {
		async function menuFixture() {
			const created = await handleMenuCreate(db, { name: "primary", label: "Primary" });
			expect(created.success).toBe(true);
			const item = await handleMenuItemCreate(db, "primary", {
				type: "custom",
				label: "Home",
				customUrl: "/",
			});
			expect(item.success).toBe(true);
			return {
				menuId: created.success ? created.data.id : "",
				itemId: item.success ? item.data.id : "",
			};
		}

		it("invalidates on create", async () => {
			const { invalidate } = makeContext({});
			const request = await makeRequest("POST", { name: "primary", label: "Primary" });

			const response = await postMenus({
				request,
				locals: { emdash: { db, storage: null }, user: admin },
				cache: { enabled: true, invalidate },
			} as Parameters<typeof postMenus>[0]);

			expect(response.status).toBe(201);
			expect(invalidate).toHaveBeenCalledWith({ tags: ["emdash:menu:primary"] });
		});

		it("returns the created menu when the purge is rejected", async () => {
			const invalidate = vi.fn().mockRejectedValue(new Error("purge rate limited"));
			const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
			const request = await makeRequest("POST", { name: "primary", label: "Primary" });

			const response = await postMenus({
				request,
				locals: { emdash: { db, storage: null }, user: admin },
				cache: { enabled: true, invalidate },
			} as Parameters<typeof postMenus>[0]);

			expect(response.status).toBe(201);
			expect(invalidate).toHaveBeenCalledOnce();
			expect(consoleError).toHaveBeenCalled();
			const menus = await db.selectFrom("_emdash_menus").select("name").execute();
			expect(menus).toEqual([{ name: "primary" }]);
		});

		it("invalidates on update", async () => {
			await menuFixture();
			const { cache, invalidate } = makeContext({ name: "primary" });
			const request = await makeRequest(
				"PUT",
				{ label: "Updated" },
				"http://localhost/_emdash/api/menus/primary",
			);

			const response = await putMenu({
				request,
				params: { name: "primary" },
				url: new URL(request.url),
				locals: { emdash: { db, storage: null }, user: admin },
				cache,
			} as Parameters<typeof putMenu>[0]);

			expect(response.status).toBe(200);
			expect(invalidate).toHaveBeenCalledWith({ tags: ["emdash:menu:primary"] });
		});

		it("invalidates on item create", async () => {
			await menuFixture();
			const { cache, invalidate } = makeContext({ name: "primary" });
			const request = await makeRequest(
				"POST",
				{ type: "custom", label: "Blog", customUrl: "/blog" },
				"http://localhost/_emdash/api/menus/primary/items",
			);

			const response = await postMenuItem({
				request,
				params: { name: "primary" },
				url: new URL(request.url),
				locals: { emdash: { db, storage: null }, user: admin },
				cache,
			} as Parameters<typeof postMenuItem>[0]);

			expect(response.status).toBe(201);
			expect(invalidate).toHaveBeenCalledWith({ tags: ["emdash:menu:primary"] });
		});

		it("invalidates on item update", async () => {
			const { itemId } = await menuFixture();
			const { cache, invalidate } = makeContext({ name: "primary", id: itemId });
			const request = await makeRequest(
				"PUT",
				{ label: "Updated" },
				`http://localhost/_emdash/api/menus/primary/items/${itemId}`,
			);

			const response = await putMenuItem({
				request,
				params: { name: "primary", id: itemId },
				url: new URL(request.url),
				locals: { emdash: { db, storage: null }, user: admin },
				cache,
			} as Parameters<typeof putMenuItem>[0]);

			expect(response.status).toBe(200);
			expect(invalidate).toHaveBeenCalledWith({ tags: ["emdash:menu:primary"] });
		});

		it("invalidates on item reorder", async () => {
			const { itemId } = await menuFixture();
			const { cache, invalidate } = makeContext({ name: "primary" });
			const request = await makeRequest(
				"POST",
				{ items: [{ id: itemId, parentId: null, sortOrder: 0 }] },
				"http://localhost/_emdash/api/menus/primary/reorder",
			);

			const response = await reorderMenuItems({
				request,
				params: { name: "primary" },
				url: new URL(request.url),
				locals: { emdash: { db, storage: null }, user: admin },
				cache,
			} as Parameters<typeof reorderMenuItems>[0]);

			expect(response.status).toBe(200);
			expect(invalidate).toHaveBeenCalledWith({ tags: ["emdash:menu:primary"] });
		});

		it("invalidates on item delete", async () => {
			const { itemId } = await menuFixture();
			const { cache, invalidate } = makeContext({ name: "primary", id: itemId });
			const request = await makeRequest(
				"DELETE",
				{},
				`http://localhost/_emdash/api/menus/primary/items/${itemId}`,
			);

			const response = await deleteMenuItem({
				request,
				params: { name: "primary", id: itemId },
				url: new URL(request.url),
				locals: { emdash: { db, storage: null }, user: admin },
				cache,
			} as Parameters<typeof deleteMenuItem>[0]);

			expect(response.status).toBe(200);
			expect(invalidate).toHaveBeenCalledWith({ tags: ["emdash:menu:primary"] });
		});

		it("invalidates on menu delete", async () => {
			await menuFixture();
			const { cache, invalidate } = makeContext({ name: "primary" });
			const request = await makeRequest("DELETE", {}, "http://localhost/_emdash/api/menus/primary");

			const response = await deleteMenu({
				request,
				params: { name: "primary" },
				url: new URL(request.url),
				locals: { emdash: { db, storage: null }, user: admin },
				cache,
			} as Parameters<typeof deleteMenu>[0]);

			expect(response.status).toBe(200);
			expect(invalidate).toHaveBeenCalledWith({ tags: ["emdash:menu:primary"] });
		});
	});

	describe("taxonomies", () => {
		async function taxonomyFixture() {
			const created = await handleTaxonomyCreate(db, {
				name: "topics",
				label: "Topics",
				hierarchical: false,
				collections: [],
			});
			expect(created.success).toBe(true);
			return { taxonomyName: "topics" };
		}

		async function termFixture() {
			await taxonomyFixture();
			const term = await handleTermCreate(db, "topics", { slug: "news", label: "News" });
			expect(term.success).toBe(true);
			return {
				slug: term.success ? term.data.term.slug : "news",
				id: term.success ? term.data.term.id : "",
			};
		}

		it("invalidates on create", async () => {
			const { cache, invalidate } = makeContext({});
			const request = await makeRequest("POST", {
				name: "topics",
				label: "Topics",
				hierarchical: false,
				collections: [],
			});

			const response = await postTaxonomies({
				request,
				locals: { emdash: { db, storage: null }, user: admin },
				cache,
			} as Parameters<typeof postTaxonomies>[0]);

			expect(response.status).toBe(201);
			expect(invalidate).toHaveBeenCalledWith({ tags: ["emdash:taxonomy:topics"] });
		});

		it("invalidates on update", async () => {
			await taxonomyFixture();
			const { cache, invalidate } = makeContext({ name: "topics" });
			const request = await makeRequest("PUT", { label: "Updated" });

			const response = await putTaxonomy({
				request,
				params: { name: "topics" },
				url: new URL(request.url),
				locals: { emdash: { db, storage: null }, user: admin },
				cache,
			} as Parameters<typeof putTaxonomy>[0]);

			expect(response.status).toBe(200);
			expect(invalidate).toHaveBeenCalledWith({ tags: ["emdash:taxonomy:topics"] });
		});

		it("invalidates on term create", async () => {
			await taxonomyFixture();
			const { cache, invalidate } = makeContext({ name: "topics" });
			const request = await makeRequest("POST", { slug: "news", label: "News" });

			const response = await postTerms({
				request,
				params: { name: "topics" },
				url: new URL(request.url),
				locals: { emdash: { db, storage: null }, user: admin },
				cache,
			} as Parameters<typeof postTerms>[0]);

			expect(response.status).toBe(201);
			expect(invalidate).toHaveBeenCalledWith({ tags: ["emdash:taxonomy:topics"] });
		});

		it("invalidates on term update", async () => {
			const { slug } = await termFixture();
			const { cache, invalidate } = makeContext({ name: "topics", slug });
			const request = await makeRequest(
				"PUT",
				{ label: "Updated" },
				`http://localhost/_emdash/api/taxonomies/topics/terms/${encodeURIComponent(slug)}`,
			);

			const response = await putTerm({
				request,
				params: { name: "topics", slug },
				url: new URL(request.url),
				locals: { emdash: { db, storage: null }, user: admin },
				cache,
			} as Parameters<typeof putTerm>[0]);

			expect(response.status).toBe(200);
			expect(invalidate).toHaveBeenCalledWith({ tags: ["emdash:taxonomy:topics"] });
		});

		it("invalidates on term reorder", async () => {
			const { id } = await termFixture();
			const { cache, invalidate } = makeContext({ name: "topics" });
			const request = await makeRequest("POST", { ids: [id] });

			const response = await reorderTerms({
				request,
				params: { name: "topics" },
				url: new URL(request.url),
				locals: { emdash: { db, storage: null }, user: admin },
				cache,
			} as Parameters<typeof reorderTerms>[0]);

			expect(response.status).toBe(200);
			expect(invalidate).toHaveBeenCalledWith({ tags: ["emdash:taxonomy:topics"] });
		});

		it("invalidates on term delete", async () => {
			const { slug } = await termFixture();
			const { cache, invalidate } = makeContext({ name: "topics", slug });
			const request = await makeRequest(
				"DELETE",
				{},
				`http://localhost/_emdash/api/taxonomies/topics/terms/${encodeURIComponent(slug)}`,
			);

			const response = await deleteTerm({
				request,
				params: { name: "topics", slug },
				url: new URL(request.url),
				locals: { emdash: { db, storage: null }, user: admin },
				cache,
			} as Parameters<typeof deleteTerm>[0]);

			expect(response.status).toBe(200);
			expect(invalidate).toHaveBeenCalledWith({ tags: ["emdash:taxonomy:topics"] });
		});

		it("invalidates on taxonomy delete", async () => {
			await taxonomyFixture();
			const { cache, invalidate } = makeContext({ name: "topics" });
			const request = await makeRequest("DELETE", {});

			const response = await deleteTaxonomy({
				request,
				params: { name: "topics" },
				url: new URL(request.url),
				locals: { emdash: { db, storage: null }, user: admin },
				cache,
			} as Parameters<typeof deleteTaxonomy>[0]);

			expect(response.status).toBe(200);
			expect(invalidate).toHaveBeenCalledWith({ tags: ["emdash:taxonomy:topics"] });
		});
	});

	describe("widget areas", () => {
		async function widgetAreaFixture() {
			const areaId = ulid();
			await db
				.insertInto("_emdash_widget_areas")
				.values({ id: areaId, name: "sidebar", label: "Sidebar" })
				.execute();
			const widgetId = ulid();
			await db
				.insertInto("_emdash_widgets")
				.values({ id: widgetId, area_id: areaId, type: "content", sort_order: 0 })
				.execute();
			return { areaId, widgetId };
		}

		beforeEach(async () => {
			const store = new Map<string, string>();
			__setObjectCacheBackendForTests(
				{
					get: (key) => Promise.resolve(store.get(key) ?? null),
					set: (key, value) => {
						store.set(key, value);
						return Promise.resolve();
					},
					delete: (key) => {
						store.delete(key);
						return Promise.resolve();
					},
				},
				{ revalidate: 60_000, defaultTtl: 3600 },
			);
			await readCachedWidgets("stale");
			await waitForDeferredTasks();
		});

		afterEach(async () => {
			await waitForDeferredTasks();
			const cached = await readCachedWidgets("fresh");
			__setObjectCacheBackendForTests(null);
			expect(cached, "widget object cache not invalidated").toBe("fresh");
		});

		function readCachedWidgets(value: string) {
			return cachedQuery({
				namespace: CacheNamespace.WIDGETS,
				key: "areas",
				load: async () => value,
			});
		}

		it("invalidates on create", async () => {
			const { cache, invalidate } = makeContext({});
			const request = await makeRequest("POST", { name: "sidebar", label: "Sidebar" });

			const response = await postWidgetAreas({
				request,
				locals: { emdash: { db, storage: null }, user: admin },
				cache,
			} as Parameters<typeof postWidgetAreas>[0]);

			expect(response.status).toBe(201);
			expect(invalidate).toHaveBeenCalledWith({ tags: ["emdash:widget-area:sidebar"] });
		});

		it("invalidates on widget create", async () => {
			await widgetAreaFixture();
			const { cache, invalidate } = makeContext({ name: "sidebar" });
			const request = await makeRequest("POST", { type: "content", title: "Hello" });

			const response = await postWidgets({
				request,
				params: { name: "sidebar" },
				url: new URL(request.url),
				locals: { emdash: { db, storage: null }, user: admin },
				cache,
			} as Parameters<typeof postWidgets>[0]);

			expect(response.status).toBe(201);
			expect(invalidate).toHaveBeenCalledWith({ tags: ["emdash:widget-area:sidebar"] });
		});

		it("invalidates on widget update", async () => {
			const { widgetId } = await widgetAreaFixture();
			const { cache, invalidate } = makeContext({ name: "sidebar", id: widgetId });
			const request = await makeRequest("PUT", { title: "Updated" });

			const response = await putWidget({
				request,
				params: { name: "sidebar", id: widgetId },
				url: new URL(request.url),
				locals: { emdash: { db, storage: null }, user: admin },
				cache,
			} as Parameters<typeof putWidget>[0]);

			expect(response.status).toBe(200);
			expect(invalidate).toHaveBeenCalledWith({ tags: ["emdash:widget-area:sidebar"] });
		});

		it("invalidates on widget reorder", async () => {
			const { widgetId } = await widgetAreaFixture();
			const { cache, invalidate } = makeContext({ name: "sidebar" });
			const request = await makeRequest("POST", { widgetIds: [widgetId] });

			const response = await reorderWidgets({
				request,
				params: { name: "sidebar" },
				url: new URL(request.url),
				locals: { emdash: { db, storage: null }, user: admin },
				cache,
			} as Parameters<typeof reorderWidgets>[0]);

			expect(response.status).toBe(200);
			expect(invalidate).toHaveBeenCalledWith({ tags: ["emdash:widget-area:sidebar"] });
		});

		it("invalidates a failed reorder only after every update settles", async () => {
			const { areaId, widgetId: failingId } = await widgetAreaFixture();
			const pendingId = ulid();
			await db
				.insertInto("_emdash_widgets")
				.values({ id: pendingId, area_id: areaId, type: "content", sort_order: 1 })
				.execute();

			let release!: () => void;
			const gate = new Promise<void>((resolve) => (release = resolve));
			let reachedPending!: () => void;
			const pendingStarted = new Promise<void>((resolve) => (reachedPending = resolve));
			const updateTable = () => ({
				set: (values: { sort_order: number }) => ({
					where: (_column: string, _op: string, id: string) => ({
						execute: async () => {
							if (id === failingId) throw new Error("update failed");
							reachedPending();
							await gate;
							return db.updateTable("_emdash_widgets").set(values).where("id", "=", id).execute();
						},
					}),
				}),
			});
			const flakyDb = new Proxy(db, {
				get(target, prop) {
					if (prop === "updateTable") return updateTable;
					const value = Reflect.get(target, prop, target);
					return typeof value === "function" ? value.bind(target) : value;
				},
			});
			vi.spyOn(console, "error").mockImplementation(() => {});
			const { cache } = makeContext({ name: "sidebar" });
			const request = await makeRequest("POST", { widgetIds: [failingId, pendingId] });

			const responsePromise = reorderWidgets({
				request,
				params: { name: "sidebar" },
				url: new URL(request.url),
				locals: { emdash: { db: flakyDb, storage: null }, user: admin },
				cache,
			} as Parameters<typeof reorderWidgets>[0]);

			await pendingStarted;
			await new Promise((resolve) => setTimeout(resolve, 0));
			await readCachedWidgets("partial");
			await waitForDeferredTasks();
			release();

			const response = await responsePromise;
			expect(response.status).toBe(500);
		});

		it("invalidates on widget delete", async () => {
			const { widgetId } = await widgetAreaFixture();
			const { cache, invalidate } = makeContext({ name: "sidebar", id: widgetId });
			const request = await makeRequest("DELETE", {});

			const response = await deleteWidget({
				request,
				params: { name: "sidebar", id: widgetId },
				url: new URL(request.url),
				locals: { emdash: { db, storage: null }, user: admin },
				cache,
			} as Parameters<typeof deleteWidget>[0]);

			expect(response.status).toBe(200);
			expect(invalidate).toHaveBeenCalledWith({ tags: ["emdash:widget-area:sidebar"] });
		});

		it("invalidates on widget area delete", async () => {
			await widgetAreaFixture();
			const { cache, invalidate } = makeContext({ name: "sidebar" });
			const request = await makeRequest("DELETE", {});

			const response = await deleteWidgetArea({
				request,
				params: { name: "sidebar" },
				url: new URL(request.url),
				locals: { emdash: { db, storage: null }, user: admin },
				cache,
			} as Parameters<typeof deleteWidgetArea>[0]);

			expect(response.status).toBe(200);
			expect(invalidate).toHaveBeenCalledWith({ tags: ["emdash:widget-area:sidebar"] });
		});

		it.each([
			{
				operation: "area create",
				handler: postWidgetAreas,
				method: "POST",
				body: () => ({ name: "sidebar", label: "Sidebar" }),
				status: 201,
			},
			{
				operation: "area delete",
				handler: deleteWidgetArea,
				method: "DELETE",
				body: () => ({}),
				status: 200,
			},
			{
				operation: "widget create",
				handler: postWidgets,
				method: "POST",
				body: () => ({ type: "content", title: "Hello" }),
				status: 201,
			},
			{
				operation: "widget update",
				handler: putWidget,
				method: "PUT",
				body: () => ({ title: "Updated" }),
				status: 200,
			},
			{
				operation: "widget delete",
				handler: deleteWidget,
				method: "DELETE",
				body: () => ({}),
				status: 200,
			},
			{
				operation: "widget reorder",
				handler: reorderWidgets,
				method: "POST",
				body: (id: string) => ({ widgetIds: [id] }),
				status: 200,
			},
		])(
			"waits for the widgets epoch write before $operation purges routes",
			async ({ operation, handler, method, body, status }) => {
				let release!: () => void;
				let signalWriteStarted!: () => void;
				const gate = new Promise<void>((resolve) => (release = resolve));
				const writeStarted = new Promise<void>((resolve) => (signalWriteStarted = resolve));
				const store = new Map<string, string>();
				__setObjectCacheBackendForTests(
					{
						get: (key) => Promise.resolve(store.get(key) ?? null),
						set: async (key, value) => {
							if (key === "em:epoch:widgets") {
								signalWriteStarted();
								await gate;
							}
							store.set(key, value);
						},
						delete: (key) => {
							store.delete(key);
							return Promise.resolve();
						},
					},
					{ revalidate: 60_000, defaultTtl: 3600 },
				);

				const widgetId = operation === "area create" ? "" : (await widgetAreaFixture()).widgetId;
				const { cache, invalidate } = makeContext({ name: "sidebar", id: widgetId });
				const request = await makeRequest(method, body(widgetId));
				const responsePromise = Promise.resolve(
					handler({
						request,
						params: { name: "sidebar", id: widgetId },
						url: new URL(request.url),
						locals: { emdash: { db, storage: null }, user: admin },
						cache,
					} as Parameters<typeof handler>[0]),
				);

				let responseSettled = false;
				void responsePromise.then(
					() => (responseSettled = true),
					() => (responseSettled = true),
				);
				try {
					await writeStarted;
					await new Promise((resolve) => setTimeout(resolve, 0));
					expect(invalidate).not.toHaveBeenCalled();
					expect(responseSettled).toBe(false);
				} finally {
					release();
				}

				const response = await responsePromise;
				expect(response.status).toBe(status);
				expect(invalidate).toHaveBeenCalledWith({ tags: ["emdash:widget-area:sidebar"] });
			},
		);

		it("returns success and purges when the widgets epoch write is rejected", async () => {
			const { widgetId } = await widgetAreaFixture();
			const { cache, invalidate } = makeContext({ name: "sidebar" });
			const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
			__setObjectCacheBackendForTests({
				get: () => Promise.resolve(null),
				set: (key) =>
					key === "em:epoch:widgets"
						? Promise.reject(new Error("epoch write failed"))
						: Promise.resolve(),
				delete: () => Promise.resolve(),
			});
			const request = await makeRequest("POST", { widgetIds: [widgetId] });
			const response = await reorderWidgets({
				request,
				params: { name: "sidebar" },
				url: new URL(request.url),
				locals: { emdash: { db, storage: null }, user: admin },
				cache,
			} as Parameters<typeof reorderWidgets>[0]);

			await waitForDeferredTasks();
			expect(response.status).toBe(200);
			expect(invalidate).toHaveBeenCalledWith({ tags: ["emdash:widget-area:sidebar"] });
			expect(consoleError).toHaveBeenCalled();
		});
	});
});
