import { Role } from "@emdash-cms/auth";
import type { Kysely } from "kysely";
import { ulid } from "ulidx";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
	handlePreviewLinkCreate,
	handlePreviewLinkExtend,
	handlePreviewLinkList,
	handlePreviewLinkRevoke,
	handlePreviewLinkSettingsUpdate,
	handlePreviewLinkSiteList,
	handlePreviewLinksRevokeAll,
	handlePreviewLinksRevokeForEntry,
	type PreviewLinkEntry,
} from "../../../src/api/handlers/preview-links.js";
import * as m103 from "../../../src/database/migrations/103_preview_links.js";
import { ContentRepository } from "../../../src/database/repositories/content.js";
import { PreviewLinkRepository } from "../../../src/database/repositories/preview-links.js";
import type { Database } from "../../../src/database/types.js";
import { setPreviewLinkSettings } from "../../../src/preview/link-settings.js";
import { createPreviewLinkToken, resolvePreviewLink } from "../../../src/preview/links.js";
import { generatePreviewToken } from "../../../src/preview/tokens.js";
import { createPostFixture } from "../../utils/fixtures.js";
import {
	describeEachDialect,
	setupForDialectWithCollections,
	teardownForDialect,
	type DialectTestContext,
} from "../../utils/test-db.js";

const SECRET = "test-preview-secret";
const DAY = 24 * 60 * 60;

const author = { id: "author", role: Role.AUTHOR };
const contributor = { id: "contributor", role: Role.CONTRIBUTOR };
const editor = { id: "editor", role: Role.EDITOR };

describeEachDialect("share links", (dialect) => {
	let ctx: DialectTestContext;
	let db: Kysely<Database>;
	let entry: PreviewLinkEntry;

	beforeEach(async () => {
		ctx = await setupForDialectWithCollections(dialect);
		db = ctx.db;
		await db
			.insertInto("users")
			.values(
				[author, contributor, editor].map((user) => ({
					id: user.id,
					email: `${user.id}@example.com`,
					name: user.id,
					role: user.role,
					email_verified: 1,
				})),
			)
			.execute();
		const created = await new ContentRepository(db).create(
			createPostFixture({ slug: "draft-post", data: { title: "Draft post" }, authorId: author.id }),
		);
		entry = { collection: "post", entryId: created.id, path: "/post/draft-post" };
	});

	afterEach(async () => {
		await teardownForDialect(ctx);
	});

	async function create(
		actor: { id: string; role: number } = author,
		input: { label?: string; expiresIn?: string | number; reuse?: boolean } = {},
	) {
		const result = await handlePreviewLinkCreate(db, { entry, actor, secret: SECRET, ...input });
		if (!result.success) throw new Error(result.error.message);
		const { link } = result.data;
		if (!link.url) throw new Error("the creator's own link has a URL");
		return { ...link, url: link.url };
	}

	async function resolve(url: string, now = new Date()) {
		const token = new URL(url, "http://localhost").searchParams.get("_preview") ?? "";
		return resolvePreviewLink(db, token, SECRET, now);
	}

	describe("checking a link", () => {
		it("opens the entry's draft while the link is active", async () => {
			const link = await create();

			expect(link.url.startsWith("/post/draft-post?_preview=pl_")).toBe(true);
			expect(await resolve(link.url)).toEqual({
				status: "valid",
				target: { collection: "post", id: entry.entryId },
				linkId: link.id,
			});
		});

		it("reports a link past its lifetime as expired", async () => {
			const link = await create(author, { expiresIn: "1h" });

			const later = new Date(Date.now() + 2 * 60 * 60 * 1000);
			expect((await resolve(link.url, later)).status).toBe("expired");
		});

		it("reports a turned-off link as revoked", async () => {
			const link = await create();
			await handlePreviewLinkRevoke(db, { linkId: link.id, actor: author });

			expect((await resolve(link.url)).status).toBe("revoked");
		});

		it.each([
			{ change: "disabled", update: { disabled: 1 } },
			{ change: "demoted below Contributor", update: { role: Role.SUBSCRIBER } },
		])("stops a link whose creator was $change", async ({ update }) => {
			const link = await create();
			await db.updateTable("users").set(update).where("id", "=", author.id).execute();

			expect((await resolve(link.url)).status).toBe("revoked");
		});

		it("stops a link whose creator was deleted", async () => {
			const link = await create();
			await db.deleteFrom("users").where("id", "=", author.id).execute();

			const resolution = await resolve(link.url);
			expect(resolution.status).not.toBe("valid");
		});

		it("rejects a token whose signature doesn't match", async () => {
			const link = await create();
			const forged = `${link.url.slice(0, -4)}AAAA`;

			expect((await resolve(forged)).status).toBe("invalid");
			const otherSecret = await createPreviewLinkToken(
				link.id,
				`post:${entry.entryId}`,
				"another-secret",
			);
			expect((await resolvePreviewLink(db, otherSecret, SECRET, new Date())).status).toBe(
				"invalid",
			);
		});

		it("rejects a signed token that names another entry than its link", async () => {
			const link = await create();
			const token = await createPreviewLinkToken(link.id, "post:someone-else", SECRET);

			expect((await resolvePreviewLink(db, token, SECRET, new Date())).status).toBe("invalid");
		});

		it("trusts a just-created link the replica hasn't seen yet, and expires an old missing one", async () => {
			const now = new Date();
			const fresh = await createPreviewLinkToken(ulid(now.getTime() - 30_000), "post:x", SECRET);
			const old = await createPreviewLinkToken(ulid(now.getTime() - 10 * 60_000), "post:x", SECRET);

			expect(await resolvePreviewLink(db, fresh, SECRET, now)).toMatchObject({
				status: "valid",
				target: { collection: "post", id: "x" },
			});
			expect((await resolvePreviewLink(db, old, SECRET, now)).status).toBe("expired");
		});

		it("ignores a link it can't look up, instead of failing the page", async () => {
			const link = await create();
			const broken = new Proxy(db, {
				get(target, property, receiver) {
					if (property === "selectFrom") {
						return () => {
							throw new Error("database unavailable");
						};
					}
					return Reflect.get(target, property, receiver);
				},
			});
			const token = new URL(link.url, "http://localhost").searchParams.get("_preview")!;
			const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);

			expect((await resolvePreviewLink(broken, token, SECRET, new Date())).status).toBe("invalid");
			expect(errors).toHaveBeenCalled();
			errors.mockRestore();
		});

		it("keeps accepting earlier signed tokens until they expire", async () => {
			const legacy = await generatePreviewToken({
				contentId: `post:${entry.entryId}`,
				secret: SECRET,
				expiresIn: 60,
			});
			const expired = await generatePreviewToken({
				contentId: `post:${entry.entryId}`,
				secret: SECRET,
				expiresIn: -60,
			});

			expect(await resolvePreviewLink(db, legacy, SECRET, new Date())).toEqual({
				status: "valid",
				target: { collection: "post", id: entry.entryId },
				linkId: null,
			});
			expect((await resolvePreviewLink(db, expired, SECRET, new Date())).status).toBe("expired");
			expect((await resolvePreviewLink(db, "junk", SECRET, new Date())).status).toBe("invalid");
		});
	});

	describe("managing links", () => {
		it("lists the entry's active links with who made them", async () => {
			const own = await create(author, { label: "Legal review" });
			await create(editor);
			const revoked = await create(contributor);
			await handlePreviewLinkRevoke(db, { linkId: revoked.id, actor: contributor });

			const result = await handlePreviewLinkList(db, { entry, actor: author, secret: SECRET });
			if (!result.success) throw new Error(result.error.message);
			expect(result.data.items.map((item) => item.createdBy.id)).toEqual([editor.id, author.id]);
			const mine = result.data.items.find((item) => item.id === own.id)!;
			expect(mine).toMatchObject({ label: "Legal review", canManage: true, viewCount: 0 });
			expect(mine.url).toContain("_preview=pl_");
			expect(result.data.items.find((item) => item.id !== own.id)).toMatchObject({
				canManage: false,
				url: null,
			});
			expect(result.data.settings).toEqual({ defaultLifetime: 7 * DAY, maxLifetime: 7 * DAY });
		});

		it("leaves out links whose creator can no longer read drafts", async () => {
			await create(author);
			await create(editor);
			await db.updateTable("users").set({ disabled: 1 }).where("id", "=", editor.id).execute();

			const list = await handlePreviewLinkList(db, { entry, actor: author, secret: SECRET });
			if (!list.success) throw new Error(list.error.message);
			expect(list.data.items.map((item) => item.createdBy.id)).toEqual([author.id]);
			const site = await handlePreviewLinkSiteList(db, { actor: editor });
			if (!site.success) throw new Error(site.error.message);
			expect(site.data.total).toBe(1);
			expect(await new PreviewLinkRepository(db).countActive(new Date())).toBe(1);
		});

		it("refuses a lifetime longer than the site allows", async () => {
			await setPreviewLinkSettings(db, { defaultLifetime: DAY, maxLifetime: DAY });

			const result = await handlePreviewLinkCreate(db, {
				entry,
				actor: author,
				secret: SECRET,
				expiresIn: "2d",
			});
			expect(result).toMatchObject({ success: false, error: { code: "VALIDATION_ERROR" } });
			const fallback = await create();
			expect(Date.parse(fallback.expiresAt) - Date.now()).toBeLessThanOrEqual(DAY * 1000);
		});

		it("lets the creator or an editor extend a link, but not another contributor", async () => {
			const link = await create(author, { expiresIn: "1h" });

			const denied = await handlePreviewLinkExtend(db, { linkId: link.id, actor: contributor });
			expect(denied).toMatchObject({ success: false, error: { code: "FORBIDDEN" } });

			const extended = await handlePreviewLinkExtend(db, { linkId: link.id, actor: editor });
			if (!extended.success) throw new Error(extended.error.message);
			expect(Date.parse(extended.data.expiresAt) - Date.now()).toBeGreaterThan(6 * DAY * 1000);
			expect((await resolve(link.url, new Date(Date.now() + 2 * DAY * 1000))).status).toBe("valid");
		});

		it("never moves a link's expiry earlier when extending it", async () => {
			await setPreviewLinkSettings(db, { defaultLifetime: 7 * DAY, maxLifetime: 30 * DAY });
			const link = await create(author, { expiresIn: "30d" });

			const extended = await handlePreviewLinkExtend(db, { linkId: link.id, actor: author });
			if (!extended.success) throw new Error(extended.error.message);
			expect(extended.data.expiresAt).toBe(link.expiresAt);
			expect((await resolve(link.url, new Date(Date.now() + 20 * DAY * 1000))).status).toBe(
				"valid",
			);
		});

		it("won't bring back a link that was turned off", async () => {
			const link = await create();
			await handlePreviewLinkRevoke(db, { linkId: link.id, actor: author });

			const result = await handlePreviewLinkExtend(db, { linkId: link.id, actor: author });
			expect(result).toMatchObject({ success: false, error: { code: "INVALID_STATE" } });
		});

		it("lets only the creator or an editor turn a link off", async () => {
			const link = await create(author);

			const denied = await handlePreviewLinkRevoke(db, { linkId: link.id, actor: contributor });
			expect(denied).toMatchObject({ success: false, error: { code: "FORBIDDEN" } });
			expect((await resolve(link.url)).status).toBe("valid");

			expect((await handlePreviewLinkRevoke(db, { linkId: link.id, actor: editor })).success).toBe(
				true,
			);
			expect((await resolve(link.url)).status).toBe("revoked");
		});

		it("turns off every link for one entry, or for the whole site", async () => {
			const first = await create(author);
			const second = await create(editor, { label: "Agency" });
			const other = await new ContentRepository(db).create(
				createPostFixture({ slug: "other", data: { title: "Other" } }),
			);
			const otherEntry = { collection: "post", entryId: other.id, path: "/post/other" };
			const elsewhere = await handlePreviewLinkCreate(db, {
				entry: otherEntry,
				actor: author,
				secret: SECRET,
			});
			if (!elsewhere.success) throw new Error(elsewhere.error.message);

			const forEntry = await handlePreviewLinksRevokeForEntry(db, {
				collection: "post",
				entryId: entry.entryId,
				actor: author,
			});
			expect(forEntry).toEqual({ success: true, data: { count: 2 } });
			expect((await resolve(first.url)).status).toBe("revoked");
			expect((await resolve(second.url)).status).toBe("revoked");
			expect((await resolve(elsewhere.data.link.url!)).status).toBe("valid");

			const all = await handlePreviewLinksRevokeAll(db, { actor: editor });
			expect(all).toEqual({ success: true, data: { count: 1 } });
			expect((await resolve(elsewhere.data.link.url!)).status).toBe("revoked");
		});

		it("pages through the site's active links with each entry's title", async () => {
			for (let index = 0; index < 3; index++) await create(author, { label: `Link ${index}` });

			const firstPage = await handlePreviewLinkSiteList(db, { actor: editor, limit: 2 });
			if (!firstPage.success) throw new Error(firstPage.error.message);
			expect(firstPage.data.total).toBe(3);
			expect(firstPage.data.items.map((item) => item.label)).toEqual(["Link 2", "Link 1"]);
			expect(firstPage.data.items[0]!.entry).toMatchObject({
				collection: "post",
				id: entry.entryId,
				title: "Draft post",
			});

			const secondPage = await handlePreviewLinkSiteList(db, {
				actor: editor,
				limit: 2,
				cursor: firstPage.data.nextCursor,
			});
			if (!secondPage.success) throw new Error(secondPage.error.message);
			expect(secondPage.data.items.map((item) => item.label)).toEqual(["Link 0"]);
			expect(secondPage.data.nextCursor).toBeUndefined();
		});

		it("returns the caller's unlabelled link again instead of adding one each time", async () => {
			const first = await create(author, { reuse: true });
			const again = await create(author, { reuse: true });
			const labelled = await create(author, { reuse: true, label: "Someone" });
			const otherUser = await create(editor, { reuse: true });

			expect(again.id).toBe(first.id);
			expect(labelled.id).not.toBe(first.id);
			expect(otherUser.id).not.toBe(first.id);

			const shorter = await create(author, { reuse: true, expiresIn: "1h" });
			expect(shorter.id).not.toBe(first.id);
			expect(Date.parse(shorter.expiresAt) - Date.now()).toBeLessThanOrEqual(60 * 60 * 1000);
		});

		it("counts views and removes links long past their end", async () => {
			const repo = new PreviewLinkRepository(db);
			const link = await create();
			await repo.recordView(link.id, new Date());
			await repo.recordView(link.id, new Date());
			expect((await repo.findById(link.id))?.viewCount).toBe(2);

			const longAgo = new Date(Date.now() - 60 * DAY * 1000);
			const stale = await repo.create({
				collection: "post",
				entryId: entry.entryId,
				label: null,
				createdBy: author.id,
				expiresAt: new Date(longAgo.getTime() + DAY * 1000),
				now: longAgo,
			});
			const deleted = await repo.deleteStale(new Date(Date.now() - 30 * DAY * 1000), 1000);

			expect(deleted).toBe(1);
			expect(await repo.findById(stale.id)).toBeNull();
			expect(await repo.findById(link.id)).not.toBeNull();
		});
	});

	describe("settings", () => {
		it.each([
			{ defaultLifetime: 30 * DAY, maxLifetime: 7 * DAY },
			{ defaultLifetime: 2 * DAY, maxLifetime: 30 * DAY },
			{ defaultLifetime: 7 * DAY, maxLifetime: 60 * DAY },
		])("rejects $defaultLifetime / $maxLifetime", async (settings) => {
			const result = await handlePreviewLinkSettingsUpdate(db, settings);
			expect(result).toMatchObject({ success: false, error: { code: "VALIDATION_ERROR" } });
		});

		it("uses a new default lifetime for new links", async () => {
			const saved = await handlePreviewLinkSettingsUpdate(db, {
				defaultLifetime: 60 * 60,
				maxLifetime: DAY,
			});
			expect(saved.success).toBe(true);

			const link = await create();
			expect(Date.parse(link.expiresAt) - Date.now()).toBeLessThanOrEqual(60 * 60 * 1000);
		});
	});

	it("can run its migration again after it already ran", async () => {
		await m103.up(db as unknown as Kysely<unknown>);
		const link = await create();
		expect((await resolve(link.url)).status).toBe("valid");
	});
});
