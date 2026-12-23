import { Role } from "@emdash-cms/auth";
import type { APIContext } from "astro";
import memoryProvider from "astro/cache/memory";
import { expect, it, vi } from "vitest";

import { DELETE, PUT } from "../../../src/astro/routes/api/admin/bylines/[id]/index.js";
import { POST as translate } from "../../../src/astro/routes/api/admin/bylines/[id]/translations.js";
import { POST } from "../../../src/astro/routes/api/admin/bylines/index.js";
import { BylineRepository } from "../../../src/database/repositories/byline.js";
import { ContentRepository } from "../../../src/database/repositories/content.js";
import type { ContentBylineCredit } from "../../../src/database/repositories/types.js";
import { resolveAuthorArchiveUrl } from "../../../src/page/jsonld-graph.js";
import { getEmDashEntry } from "../../../src/query.js";
import { runWithContext } from "../../../src/request-context.js";
import { connectMcpHarness, extractText } from "../../utils/mcp-runtime.js";
import { setupTestDatabaseWithCollections, teardownTestDatabase } from "../../utils/test-db.js";

vi.mock("astro:content", async () => {
	const { emdashLoader } = await import("../../../src/loader.js");
	const loader = emdashLoader();
	return {
		getLiveEntry: async (
			collection: string,
			filter: Parameters<NonNullable<typeof loader.loadEntry>>[0]["filter"],
		) => {
			const entry = await loader.loadEntry!({ collection, filter });
			if (!entry || "error" in entry) throw new Error("Missing entry");
			return { entry, cacheHint: entry.cacheHint };
		},
	};
});

it.each(
	["REST", "MCP"].flatMap((api) =>
		["link", "translation", "rename"].map((action) => ({ api, action })),
	),
)("refreshes only affected cached author URLs on $action via $api", async ({ api, action }) => {
	const db = await setupTestDatabaseWithCollections();
	const provider = memoryProvider(undefined);
	const cache = {
		enabled: true,
		invalidate: provider.invalidate.bind(provider),
	} as APIContext["cache"];
	const user = { id: "user_admin", role: Role.ADMIN };
	const harness = await connectMcpHarness({ db, userId: user.id, userRole: user.role, cache });
	try {
		await db
			.insertInto("users")
			.values({ ...user, email: "ada@example.org", name: "Ada", email_verified: 1 })
			.execute();
		const bylines = new BylineRepository(db);
		const posts = new ContentRepository(db);
		async function publish(slug: string, authorId: string, ids: string[] = []) {
			const post = await posts.create({
				type: "post",
				slug,
				status: "published",
				authorId,
				data: { title: slug },
			});
			if (ids.length)
				await bylines.setContentBylines(
					"post",
					post.id,
					ids.map((bylineId) => ({ bylineId })),
				);
		}
		const siteUrl = "https://example.org";
		let renders = 0;
		async function read(slug: string) {
			const url = new URL(`/blog/${slug}`, siteUrl);
			const response = await provider.onRequest!(
				{ request: new Request(url), url, logger: console },
				() =>
					runWithContext({ db, editMode: false, routeCacheFill: true }, async () => {
						renders++;
						const { entry, cacheHint } = await getEmDashEntry<
							"post",
							{ bylines: ContentBylineCredit[] }
						>("post", slug);
						const urls = entry!.data.bylines.map(({ byline }) =>
							resolveAuthorArchiveUrl(byline, "/authors/{slug}", siteUrl),
						);
						return new Response(urls.join(","), {
							headers: {
								"CDN-Cache-Control": "max-age=60",
								"Cache-Tag": cacheHint.tags!.join(","),
							},
						});
					}),
			);
			return response.text();
		}
		async function write(
			method: "PUT" | "DELETE" | "POST",
			id?: string,
			body?: Record<string, unknown>,
		) {
			if (api === "REST") {
				const handler =
					method === "POST" ? (id ? translate : POST) : method === "PUT" ? PUT : DELETE;
				const response = await handler({
					params: { id },
					locals: { user, emdash: harness.handlers },
					cache,
					request: new Request(`${siteUrl}/_emdash/api/admin/bylines/${id ?? ""}`, {
						method,
						headers: { "Content-Type": "application/json" },
						body: JSON.stringify(body),
					}),
				} as unknown as APIContext);
				expect(response.status, await response.text()).toBe(method === "POST" ? 201 : 200);
			} else {
				const result = await harness.client.callTool({
					name:
						method === "POST"
							? "byline_create"
							: method === "PUT"
								? "byline_update"
								: "byline_delete",
					arguments: method === "POST" ? { translationOf: id, ...body } : { id, ...body },
				});
				expect(result.isError, extractText(result)).toBeFalsy();
			}
		}
		if (action === "link") {
			await db
				.insertInto("users")
				.values({
					...user,
					id: "other",
					email: "other@example.org",
					name: "Other",
					email_verified: 1,
				})
				.execute();
			await publish("first", user.id);
			await publish("second", "other");
			async function checkLinks(first: string, second: string, count: number) {
				expect(await read("first")).toBe(first);
				expect(await read("second")).toBe(second);
				expect(renders).toBe(count);
			}
			await checkLinks("", "", 2);
			await write("POST", undefined, { slug: "ada", displayName: "Ada", userId: user.id });
			const url = `${siteUrl}/authors/ada`;
			await checkLinks(url, "", 3);
			const profile = await bylines.findBySlug("ada");
			await write("PUT", profile!.id, { userId: "other" });
			await checkLinks("", url, 5);
			await write("PUT", profile!.id, { userId: null });
			await checkLinks("", "", 6);
			await write("PUT", profile!.id, { userId: user.id });
			await checkLinks(url, "", 7);
			return;
		}
		const bob = await bylines.create({ slug: "bob", displayName: "Bob" });
		await publish("unrelated", user.id, [bob.id]);
		if (action === "translation") {
			const source = await bylines.create({ slug: "auteur", displayName: "Auteur", locale: "fr" });
			await publish("missing", user.id, [source.id]);
			await publish("shared", user.id, [bob.id, source.id]);
			expect(await read("missing")).toBe("");
			expect(await read("shared")).toBe(`${siteUrl}/authors/bob`);
			expect(await read("unrelated")).toBe(`${siteUrl}/authors/bob`);
			await write("POST", source.id, { slug: "author", displayName: "Author", locale: "en" });
			expect(await read("missing")).toBe(`${siteUrl}/authors/author`);
			expect(await read("shared")).toBe(`${siteUrl}/authors/bob,${siteUrl}/authors/author`);
			expect(await read("unrelated")).toBe(`${siteUrl}/authors/bob`);
			expect(renders).toBe(5);
			const translated = await bylines.findBySlug("author");
			await write("DELETE", translated!.id);
			expect(await read("missing")).toBe("");
			await write("POST", undefined, { slug: "ada", displayName: "Ada", userId: user.id });
			expect(await read("missing")).toBe("");
			expect(renders).toBe(6);
			await write("DELETE", source.id);
			expect(await read("missing")).toBe(`${siteUrl}/authors/ada`);
			expect(await read("unrelated")).toBe(`${siteUrl}/authors/bob`);
			expect(renders).toBe(7);
			return;
		}
		const ada = await bylines.create({ slug: "ada", displayName: "Ada", userId: user.id });
		await publish("inferred", user.id);
		await publish("shared", user.id, [bob.id, ada.id]);
		async function check(author: string) {
			expect(await read("inferred")).toBe(`${siteUrl}/authors/${author}`);
			expect(await read("shared")).toBe(`${siteUrl}/authors/bob,${siteUrl}/authors/${author}`);
			expect(await read("unrelated")).toBe(`${siteUrl}/authors/bob`);
		}
		await check("ada");
		await check("ada");
		expect(renders).toBe(3);
		await write("PUT", ada.id, { slug: "ada-lovelace" });
		await check("ada-lovelace");
		expect(renders).toBe(5);
		await write("DELETE", ada.id);
		expect(await read("inferred")).toBe("");
		expect(await read("shared")).toBe(`${siteUrl}/authors/bob`);
		expect(await read("unrelated")).toBe(`${siteUrl}/authors/bob`);
		expect(renders).toBe(7);
	} finally {
		await harness.cleanup();
		await teardownTestDatabase(db);
	}
});
