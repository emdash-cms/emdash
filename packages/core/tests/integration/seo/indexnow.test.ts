import { Role } from "@emdash-cms/auth";
import { afterEach, beforeEach, it, expect, vi } from "vitest";

import { POST } from "../../../src/astro/routes/api/indexnow.js";
import { OptionsRepository } from "../../../src/database/repositories/options.js";
import { waitForDeferredTasks } from "../../../src/deferred-tasks.js";
import type { EmDashRuntime } from "../../../src/emdash-runtime.js";
import { SchemaRegistry } from "../../../src/schema/registry.js";
import {
	batchIndexNow,
	configureIndexNow,
	indexNowInfo,
	keyResponse,
} from "../../../src/seo/indexnow-runtime.js";
import * as transport from "../../../src/seo/indexnow.js";
import { getSiteSettingsWithDb } from "../../../src/settings/index.js";
import { classifySetting } from "../../../src/transfer/format/settings.js";
import { createTestRuntime, handlersFromRuntime } from "../../utils/mcp-runtime.js";
import {
	describeEachDialect,
	setupForDialectWithCollections,
	teardownForDialect,
	type DialectTestContext,
} from "../../utils/test-db.js";

describeEachDialect("IndexNow delivery", (dialect) => {
	let ctx: DialectTestContext;
	let runtime: EmDashRuntime;
	let options: OptionsRepository;
	const send = vi.fn<typeof fetch>();
	beforeEach(async () => {
		ctx = await setupForDialectWithCollections(dialect);
		runtime = createTestRuntime(ctx.db);
		options = new OptionsRepository(ctx.db);
		await new SchemaRegistry(ctx.db).updateCollection("post", {
			supports: ["drafts", "revisions"],
			routable: true,
			urlPattern: "/posts/{slug}",
		});
		await options.set("site:url", "https://example.org");
		send.mockReset().mockResolvedValue(new Response(null, { status: 202 }));
		vi.spyOn(transport, "indexNowFetch").mockImplementation(send);
	});
	afterEach(async () => {
		await waitForDeferredTasks();
		vi.restoreAllMocks();
		await teardownForDialect(ctx);
	});

	async function draft(slug: string) {
		const created = await runtime.handleContentCreate("post", { slug, data: { title: slug } });
		if (!created.success) throw new Error(created.error.message);
		return created.data.item.id;
	}
	async function publish(id: string) {
		const result = await runtime.handleContentPublish("post", id);
		if (!result.success) throw new Error(result.error.message);
	}
	function urls(index = 0) {
		const body = send.mock.calls[index]?.[1]?.body;
		if (typeof body !== "string") throw new Error("Missing submission");
		return JSON.parse(body).urlList;
	}
	async function keyPath() {
		const config = await options.get<{ key: string }>("site:indexnow");
		return "/" + config?.key + ".txt";
	}
	async function post(body: unknown, role: number) {
		return POST({
			request: new Request("https://example.org/_emdash/api/indexnow", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(body),
			}),
			locals: { emdash: handlersFromRuntime(runtime), user: { id: "other", role } },
		} as unknown as Parameters<typeof POST>[0]);
	}
	it("stays opt-in, isolates the key and immediately revokes old key files", async () => {
		await publish(await draft("off"));
		await waitForDeferredTasks();
		expect(send).not.toHaveBeenCalled();
		expect((await post({ action: "enable" }, Role.EDITOR)).status).toBe(403);
		expect((await post({ action: "enable" }, Role.ADMIN)).status).toBe(200);
		const path = await keyPath();
		expect(await (await keyResponse(ctx.db, path))?.text()).toBe(path.slice(1, -4));
		expect(await getSiteSettingsWithDb(ctx.db)).not.toHaveProperty("indexnow");
		expect(classifySetting("site:indexnow")).toBe("targetLocal");
		await configureIndexNow(ctx.db, "rotate");
		expect(await keyResponse(ctx.db, path)).toBeNull();
		const rotated = await keyPath();
		expect(await keyResponse(ctx.db, rotated)).not.toBeNull();
		await configureIndexNow(ctx.db, "disable");
		expect(await keyResponse(ctx.db, rotated)).toBeNull();
	});
	it("batches public changes and keeps a draft slug private until republished", async () => {
		await configureIndexNow(ctx.db, "enable");
		const id = await draft("one");
		await batchIndexNow(ctx.db, async () => {
			await publish(id);
			await publish(await draft("two"));
			expect(send).not.toHaveBeenCalled();
		});
		await waitForDeferredTasks();
		expect(send).toHaveBeenCalledTimes(1);
		expect(urls()).toEqual(["https://example.org/posts/one", "https://example.org/posts/two"]);
		expect((await runtime.handleContentUpdate("post", id, { slug: "new" })).success).toBe(true);
		await waitForDeferredTasks();
		expect(send).toHaveBeenCalledTimes(1);
		await publish(id);
		await waitForDeferredTasks();
		expect(urls(1)).toEqual(["https://example.org/posts/new", "https://example.org/posts/one"]);
		expect((await runtime.handleContentUnpublish("post", id)).success).toBe(true);
		await waitForDeferredTasks();
		expect(urls(2)).toEqual(["https://example.org/posts/new"]);
	});
	it("retains the removed public URL on trash and waits for republication after restore", async () => {
		const id = await draft("old");
		await publish(id);
		await waitForDeferredTasks();
		await configureIndexNow(ctx.db, "enable");
		expect((await runtime.handleContentDelete("post", id)).success).toBe(true);
		await waitForDeferredTasks();
		expect(urls()).toEqual(["https://example.org/posts/old"]);
		expect((await runtime.handleContentRestore("post", id)).success).toBe(true);
		await waitForDeferredTasks();
		expect(send).toHaveBeenCalledTimes(1);
		await publish(id);
		await waitForDeferredTasks();
		expect(urls(1)).toEqual(urls());
	});
	it("batches scheduled publications after they go live", async () => {
		await configureIndexNow(ctx.db, "enable");
		for (const slug of ["first", "second"]) {
			const id = await draft(slug);
			expect(
				(
					await runtime.handleContentSchedule(
						"post",
						id,
						new Date(Date.now() + 60000).toISOString(),
					)
				).success,
			).toBe(true);
			await ctx.db
				.updateTable("ec_post")
				.set({ scheduled_at: new Date(Date.now() - 1000).toISOString() })
				.where("id", "=", id)
				.execute();
		}
		expect(send).not.toHaveBeenCalled();
		expect(await runtime.publishScheduled()).toHaveLength(2);
		await waitForDeferredTasks();
		expect(send).toHaveBeenCalledTimes(1);
		expect(urls().toSorted()).toEqual([
			"https://example.org/posts/first",
			"https://example.org/posts/second",
		]);
	});
	it("shares a rate limit across requests and keeps the original submission time", async () => {
		await configureIndexNow(ctx.db, "enable");
		send.mockResolvedValueOnce(
			new Response(null, { status: 429, headers: { "Retry-After": "300" } }),
		);
		await publish(await draft("limited"));
		await waitForDeferredTasks();
		const info = await indexNowInfo(ctx.db);
		expect(info.status).toBe(429);
		await publish(await draft("waiting"));
		await waitForDeferredTasks();
		expect(send).toHaveBeenCalledTimes(1);
		expect(await indexNowInfo(ctx.db)).toEqual(info);
		expect(await options.get("emdash:indexnow_status")).toMatchObject({
			pending: ["https://example.org/posts/limited", "https://example.org/posts/waiting"],
		});
	});
	it("preserves the retry deadline and queue across key rotation", async () => {
		await configureIndexNow(ctx.db, "enable");
		send.mockResolvedValueOnce(
			new Response(null, { status: 429, headers: { "Retry-After": "300" } }),
		);
		await publish(await draft("limited"));
		await waitForDeferredTasks();
		await configureIndexNow(ctx.db, "rotate");
		await publish(await draft("next"));
		await waitForDeferredTasks();
		expect(send).toHaveBeenCalledTimes(1);
		expect(await options.get("emdash:indexnow_status")).toMatchObject({
			pending: ["https://example.org/posts/limited", "https://example.org/posts/next"],
		});
	});
	it("serializes concurrent notifications behind an in-flight rate limit", async () => {
		const one = await draft("one");
		const two = await draft("two");
		await configureIndexNow(ctx.db, "enable");
		let release!: (response: Response) => void;
		send.mockImplementationOnce(
			() =>
				new Promise<Response>((resolve) => {
					release = resolve;
				}),
		);
		await publish(one);
		await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
		try {
			await publish(two);
		} finally {
			release(new Response(null, { status: 429, headers: { "Retry-After": "120" } }));
		}
		await waitForDeferredTasks();
		expect(send).toHaveBeenCalledTimes(1);
		expect(await options.get("emdash:indexnow_status")).toMatchObject({
			pending: ["https://example.org/posts/one", "https://example.org/posts/two"],
		});
	});

	it("checks ownership and pauses on key errors until rotation", async () => {
		const id = await draft("manual");
		await publish(id);
		await waitForDeferredTasks();
		await configureIndexNow(ctx.db, "enable");
		const body = { action: "submit", collection: "post", id };
		expect((await post(body, Role.AUTHOR)).status).toBe(403);
		send.mockResolvedValueOnce(new Response(null, { status: 403 }));
		expect((await post(body, Role.EDITOR)).status).toBe(202);
		await waitForDeferredTasks();
		expect(await indexNowInfo(ctx.db)).toMatchObject({
			reason: "paused",
			status: 403,
			submittedAt: expect.any(Number),
		});
		expect((await post(body, Role.EDITOR)).status).toBe(409);
		await configureIndexNow(ctx.db, "rotate");
		expect((await post(body, Role.EDITOR)).status).toBe(202);
		await waitForDeferredTasks();
		expect(await indexNowInfo(ctx.db)).toMatchObject({ reason: null, status: 202 });
		await options.set("site:staging", true);
		expect((await post(body, Role.EDITOR)).status).toBe(409);
		expect(send).toHaveBeenCalledTimes(2);
	});
});
