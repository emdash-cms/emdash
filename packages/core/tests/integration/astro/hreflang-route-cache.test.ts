import { Role } from "@emdash-cms/auth";
import memoryProvider from "astro/cache/memory";
import { expect, it, vi } from "vitest";

import { PUT } from "../../../src/astro/routes/api/content/[collection]/[id].js";
import { POST as publish } from "../../../src/astro/routes/api/content/[collection]/[id]/publish.js";
import { POST as unpublish } from "../../../src/astro/routes/api/content/[collection]/[id]/unpublish.js";
import { ContentRepository } from "../../../src/database/repositories/content.js";
import { setI18nConfig } from "../../../src/i18n/config.js";
import { emdashLoader } from "../../../src/loader.js";
import { PluginContextFactory } from "../../../src/plugins/context.js";
import { definePlugin } from "../../../src/plugins/define-plugin.js";
import { runWithContext } from "../../../src/request-context.js";
import { SchemaRegistry } from "../../../src/schema/registry.js";
import { getHreflangAlternatesWithDb } from "../../../src/seo/hreflang.js";
import { handlersFromRuntime } from "../../utils/mcp-runtime.js";
import { createSandboxTestRuntime } from "../../utils/sandbox-runtime.js";
import { setupTestDatabaseWithCollections, teardownTestDatabase } from "../../utils/test-db.js";

it("keeps successful sandbox writes when the runtime cache provider fails", async () => {
	const db = await setupTestDatabaseWithCollections();
	const log = vi.spyOn(console, "error").mockImplementation(() => {});
	try {
		await new SchemaRegistry(db).updateCollection("post", { supports: ["drafts"] });
		const repo = new ContentRepository(db);
		const item = await repo.create({
			type: "post",
			status: "published",
			slug: "old",
			data: { title: "Old" },
		});
		const { runtime, contentActions } = createSandboxTestRuntime(db);
		const failure = new Error("Cache unavailable");
		runtime.setPluginContentCacheInvalidator(async () => {
			throw failure;
		});
		await contentActions.update!("writer", "post", item.id, { slug: "new" });
		expect((await repo.findById("post", item.id))?.slug).toBe("new");
		expect(await contentActions.delete!("writer", "post", item.id)).toBe(true);
		expect(await repo.isTrashed("post", item.id)).toBe(true);
		expect(log.mock.calls.filter(([, error]) => error === failure)).toHaveLength(2);
	} finally {
		log.mockRestore();
		await teardownTestDatabase(db);
	}
});

it.each([true, false])(
	"refreshes only the affected translation group across SEO, slug and publication changes (revisions: %s)",
	async (revisions) => {
		const db = await setupTestDatabaseWithCollections();
		setI18nConfig({ defaultLocale: "en", locales: ["en", "fr"] });
		try {
			await new SchemaRegistry(db).updateCollection("post", {
				supports: revisions ? ["drafts", "revisions"] : ["drafts"],
				hasSeo: true,
				urlPattern: "/blog/{slug}",
			});
			const repo = new ContentRepository(db);
			const create = (slug: string, locale: string, translationOf?: string) =>
				repo.create({
					type: "post",
					status: "published",
					slug,
					locale,
					translationOf,
					data: { title: slug },
				});
			const en = await create("hello", "en");
			const fr = await create("bonjour", "fr", en.id);
			const other = await create("other", "en");
			const { runtime, contentActions } = createSandboxTestRuntime(db, {
				plugins: [
					definePlugin({
						id: "slug-from-title",
						version: "1.0.0",
						capabilities: ["content:write"],
						hooks: {
							"content:beforeSave": async ({ content }) => {
								if (content.title === "Bienvenue") return { ...content, slug: "bienvenue" };
							},
						},
					}),
				],
			});
			const emdash = handlersFromRuntime(runtime);
			const provider = memoryProvider(undefined);
			const siteUrl = "https://example.org";
			let renders = 0;
			async function read(id: string) {
				const url = new URL(`/blog/${id}`, siteUrl);
				const response = await provider.onRequest!(
					{ request: new Request(url), url, logger: console },
					() =>
						runWithContext({ db, editMode: false, routeCacheFill: true }, async () => {
							renders++;
							const entry = await emdashLoader().loadEntry!({
								filter: { type: "post", id, locale: "en" },
							});
							if (!entry || "error" in entry) throw new Error("Missing entry");
							const links = await getHreflangAlternatesWithDb(db, "post", id, { siteUrl });
							return new Response(
								links
									.map(({ hreflang, href }) => `<link hreflang="${hreflang}" href="${href}">`)
									.join(""),
								{
									headers: {
										"CDN-Cache-Control": "max-age=60",
										"Cache-Tag": entry.cacheHint!.tags!.join(","),
									},
								},
							);
						}),
				);
				return response.text();
			}
			async function write(body: object, handler = PUT) {
				const response = await handler({
					url: new URL("/?locale=fr", siteUrl),
					params: { collection: "post", id: fr.id },
					request: new Request(`${siteUrl}/_emdash/api/content/post/${fr.id}?locale=fr`, {
						method: handler === PUT ? "PUT" : "POST",
						headers: { "Content-Type": "application/json" },
						body: JSON.stringify(body),
					}),
					locals: { emdash, user: { id: "user_admin", role: Role.ADMIN } },
					cache: { enabled: true, invalidate: provider.invalidate.bind(provider) },
				} as unknown as Parameters<typeof PUT>[0]);
				expect(response.status, await response.text()).toBe(200);
			}
			const before = await read(en.id);
			expect(before).toContain('hreflang="fr"');
			expect(await read(en.id)).toBe(before);
			await read(other.id);
			expect(renders).toBe(2);
			await write({ seo: { canonical: `${siteUrl}/elsewhere` } });
			expect(await getHreflangAlternatesWithDb(db, "post", en.id, { siteUrl })).not.toContainEqual(
				expect.objectContaining({ hreflang: "fr" }),
			);
			expect(await read(en.id)).not.toContain('hreflang="fr"');
			await write({ seo: { canonical: null } });
			expect(await read(en.id)).toBe(before);
			await write({ slug: "salut" });
			if (revisions) {
				expect(await read(en.id)).toBe(before);
				expect(renders).toBe(4);
				await write({}, publish);
			}
			expect(await read(en.id)).toBe(before.replace("bonjour", "salut"));
			await write({}, unpublish);
			expect(await read(en.id)).not.toContain('hreflang="fr"');
			await write({}, publish);
			expect(await read(en.id)).toContain("/salut");
			const invalidateContentCache = (tags: string[]) => provider.invalidate({ tags });
			const { content } = new PluginContextFactory({ db, contentActions }).createContext(
				definePlugin({ id: "seo-writer", version: "1.0.0", capabilities: ["content:write"] }),
			);
			if (!content || !("update" in content)) throw new Error("Missing content writer");
			await runWithContext({ db, editMode: false, invalidateContentCache }, () =>
				content.update("post", fr.id, { seo: { noIndex: true } }),
			);
			runtime.setPluginContentCacheInvalidator(invalidateContentCache);
			expect(await read(en.id)).not.toContain('hreflang="fr"');
			await content.update("post", fr.id, { seo: { noIndex: false } });
			expect(await read(en.id)).toContain("/salut");
			const version = await contentActions.getVersioned("publisher", "post", fr.id);
			await contentActions.unpublish("publisher", "post", fr.id, { _rev: version!._rev });
			expect(await read(en.id)).not.toContain('hreflang="fr"');
			await db
				.updateTable("ec_post")
				.set({ scheduled_at: new Date(Date.now() - 1000).toISOString() })
				.where("id", "=", fr.id)
				.execute();
			await runtime.publishScheduled();
			expect(await read(en.id)).toContain("/salut");
			const sandbox = "sandbox-writer";
			const update = (slug: string) =>
				runWithContext({ db, editMode: false, invalidateContentCache }, () =>
					contentActions.update!(sandbox, "post", fr.id, { slug }),
				);
			runtime.setPluginContentCacheInvalidator(undefined);
			await update("coucou");
			expect(await read(en.id)).toContain(revisions ? "/salut" : "/coucou");
			expect(renders).toBe(revisions ? 11 : 12);
			contentActions.begin!(sandbox, "delete", invalidateContentCache);
			try {
				expect(await contentActions.delete!(sandbox, "post", fr.id, "delete")).toBe(true);
				expect(await read(en.id)).not.toContain('hreflang="fr"');
				expect(await contentActions.delete!(sandbox, "post", fr.id, "delete")).toBe(false);
				await expect(update("missing")).rejects.toMatchObject({ code: "NOT_FOUND" });
				await read(en.id);
				expect(renders).toBe(revisions ? 12 : 13);
			} finally {
				await contentActions.flush(sandbox, "delete");
			}
			runtime.setPluginContentCacheInvalidator(invalidateContentCache);
			await repo.restore("post", fr.id);
			await write({}, publish);
			expect(await read(en.id)).toContain('hreflang="fr"');
			expect(await content.delete("post", fr.id)).toBe(true);
			expect(await read(en.id)).not.toContain('hreflang="fr"');
			expect(await content.delete("post", fr.id)).toBe(false);
			await read(en.id);
			await read(other.id);
			expect(renders).toBe(revisions ? 14 : 15);
			await repo.restore("post", fr.id);
			await write({}, publish);
			const original = await read(en.id);
			expect(original).toContain('hreflang="fr"');
			await write({ data: { title: "Bienvenue" } });
			if (revisions) {
				expect(await read(en.id)).toBe(original);
				await write({}, publish);
			}
			expect(await read(en.id)).toContain("/bienvenue");
		} finally {
			setI18nConfig(null);
			await teardownTestDatabase(db);
		}
	},
);
