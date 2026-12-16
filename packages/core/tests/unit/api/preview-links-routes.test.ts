import { Role } from "@emdash-cms/auth";
import type { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { handleContentGet } from "../../../src/api/handlers/content.js";
import { POST as disableUser } from "../../../src/astro/routes/api/admin/users/[id]/disable.js";
import { POST as enableUser } from "../../../src/astro/routes/api/admin/users/[id]/enable.js";
import { PUT as updateUser } from "../../../src/astro/routes/api/admin/users/[id]/index.js";
import {
	GET as listEntryLinks,
	POST as createEntryLink,
} from "../../../src/astro/routes/api/content/[collection]/[id]/preview-links/index.js";
import { POST as revokeEntryLinks } from "../../../src/astro/routes/api/content/[collection]/[id]/preview-links/revoke.js";
import {
	DELETE as revokeLink,
	PATCH as extendLink,
} from "../../../src/astro/routes/api/preview-links/[linkId].js";
import { GET as listSiteLinks } from "../../../src/astro/routes/api/preview-links/index.js";
import { POST as revokeSiteLinks } from "../../../src/astro/routes/api/preview-links/revoke.js";
import {
	GET as getSettings,
	PUT as putSettings,
} from "../../../src/astro/routes/api/settings/preview-links.js";
import { ContentRepository } from "../../../src/database/repositories/content.js";
import type { Database } from "../../../src/database/types.js";
import { createPostFixture } from "../../utils/fixtures.js";
import { setupTestDatabaseWithCollections, teardownTestDatabase } from "../../utils/test-db.js";

type User = { id: string; role: number };

const users = {
	subscriber: { id: "subscriber", role: Role.SUBSCRIBER },
	contributor: { id: "contributor", role: Role.CONTRIBUTOR },
	author: { id: "author", role: Role.AUTHOR },
	otherAuthor: { id: "other-author", role: Role.AUTHOR },
	editor: { id: "editor", role: Role.EDITOR },
	admin: { id: "admin", role: Role.ADMIN },
} satisfies Record<string, User>;

describe("share link routes", () => {
	let db: Kysely<Database>;
	let postId: string;

	beforeEach(async () => {
		db = await setupTestDatabaseWithCollections();
		await db
			.insertInto("users")
			.values(
				Object.values(users).map((user) => ({
					id: user.id,
					email: `${user.id}@example.com`,
					role: user.role,
					email_verified: 1,
				})),
			)
			.execute();
		const created = await new ContentRepository(db).create(
			createPostFixture({ slug: "draft", data: { title: "Draft" }, authorId: users.author.id }),
		);
		postId = created.id;
	});

	afterEach(async () => {
		await teardownTestDatabase(db);
	});

	function call<T extends (context: never) => Response | Promise<Response>>(
		route: T,
		opts: {
			user: User;
			method?: string;
			params?: Record<string, string>;
			body?: unknown;
			path?: string;
			tokenScopes?: string[];
		},
	): Promise<Response> {
		const url = new URL(`http://localhost${opts.path ?? "/_emdash/api/preview-links"}`);
		const request = new Request(url, {
			method: opts.method ?? "GET",
			headers: { "Content-Type": "application/json" },
			body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
		});
		return Promise.resolve(
			route({
				params: opts.params ?? {},
				request,
				url,
				locals: {
					emdash: {
						db,
						config: {},
						handleContentGet: (
							collection: string,
							id: string,
							locale?: string,
							refs?: { includeDrafts: boolean },
						) => handleContentGet(db, collection, id, locale, refs),
					},
					user: opts.user,
					tokenScopes: opts.tokenScopes,
				},
			} as never),
		);
	}

	const entryParams = () => ({ collection: "post", id: postId });

	async function createLink(user: User) {
		const response = await call(createEntryLink, {
			user,
			method: "POST",
			params: entryParams(),
			body: {},
		});
		expect(response.status).toBe(201);
		const { link } = (await response.json()).data as { link: { id: string; url: string } };
		return link;
	}

	it("lets a contributor share a draft, with an absolute link, but not a subscriber", async () => {
		const link = await createLink(users.contributor);
		expect(link.url.startsWith("http://localhost/post/")).toBe(true);

		const denied = await call(createEntryLink, {
			user: users.subscriber,
			method: "POST",
			params: entryParams(),
			body: {},
		});
		expect(denied.status).toBe(403);

		const listed = await call(listEntryLinks, { user: users.contributor, params: entryParams() });
		expect(listed.status).toBe(200);
		expect((await listed.json()).data.items).toHaveLength(1);
	});

	it("refuses an API token without content:read", async () => {
		const response = await call(createEntryLink, {
			user: users.admin,
			method: "POST",
			params: entryParams(),
			body: {},
			tokenScopes: ["content:write"],
		});
		expect(response.status).toBe(403);
	});

	it("lets an API token extend a link only with content:read", async () => {
		const link = await createLink(users.admin);
		const extend = (tokenScopes: string[]) =>
			call(extendLink, {
				user: users.admin,
				method: "PATCH",
				params: { linkId: link.id },
				body: {},
				tokenScopes,
			});

		expect((await extend(["content:write"])).status).toBe(403);
		expect((await extend(["content:read", "content:write"])).status).toBe(200);
	});

	it("returns 404 for an entry that doesn't exist", async () => {
		const response = await call(createEntryLink, {
			user: users.admin,
			method: "POST",
			params: { collection: "post", id: "missing" },
			body: {},
		});
		expect(response.status).toBe(404);
	});

	it("lets a contributor turn off only their own link", async () => {
		const own = await createLink(users.contributor);
		const someoneElses = await createLink(users.otherAuthor);

		const denied = await call(revokeLink, {
			user: users.contributor,
			method: "DELETE",
			params: { linkId: someoneElses.id },
		});
		expect(denied.status).toBe(403);

		const allowed = await call(revokeLink, {
			user: users.contributor,
			method: "DELETE",
			params: { linkId: own.id },
		});
		expect(allowed.status).toBe(200);
	});

	it("lets the entry's author or an editor turn off all its links, but not another author", async () => {
		await createLink(users.contributor);

		const otherAuthor = await call(revokeEntryLinks, {
			user: users.otherAuthor,
			method: "POST",
			params: entryParams(),
		});
		expect(otherAuthor.status).toBe(403);

		const owner = await call(revokeEntryLinks, {
			user: users.author,
			method: "POST",
			params: entryParams(),
		});
		expect(owner.status).toBe(200);
		expect((await owner.json()).data).toEqual({ count: 1 });

		await createLink(users.contributor);
		const editor = await call(revokeEntryLinks, {
			user: users.editor,
			method: "POST",
			params: entryParams(),
		});
		expect((await editor.json()).data).toEqual({ count: 1 });
	});

	it("keeps the site-wide list and turn-off-all for admins", async () => {
		await createLink(users.contributor);

		for (const route of [listSiteLinks, revokeSiteLinks]) {
			const denied = await call(route, { user: users.editor, method: "POST" });
			expect(denied.status).toBe(403);
		}
		const list = await call(listSiteLinks, { user: users.admin });
		expect((await list.json()).data.total).toBe(1);
		const revoked = await call(revokeSiteLinks, { user: users.admin, method: "POST" });
		expect((await revoked.json()).data).toEqual({ count: 1 });
	});

	it("keeps a disabled user's links off after the user is enabled again", async () => {
		await createLink(users.contributor);
		const params = { id: users.contributor.id };

		expect((await call(disableUser, { user: users.admin, method: "POST", params })).status).toBe(
			200,
		);
		expect((await call(enableUser, { user: users.admin, method: "POST", params })).status).toBe(
			200,
		);

		const listed = await call(listEntryLinks, { user: users.admin, params: entryParams() });
		expect((await listed.json()).data.items).toHaveLength(0);
		const row = await db.selectFrom("_emdash_preview_links").selectAll().executeTakeFirstOrThrow();
		expect(row.revoked_by).toBe(users.admin.id);
	});

	it("turns off a user's links when they lose draft access, and only then", async () => {
		await createLink(users.contributor);
		await createLink(users.author);

		const promoted = await call(updateUser, {
			user: users.admin,
			method: "PUT",
			params: { id: users.author.id },
			body: { role: Role.EDITOR },
		});
		expect(promoted.status).toBe(200);
		const demoted = await call(updateUser, {
			user: users.admin,
			method: "PUT",
			params: { id: users.contributor.id },
			body: { role: Role.SUBSCRIBER },
		});
		expect(demoted.status).toBe(200);

		const rows = await db
			.selectFrom("_emdash_preview_links")
			.select(["created_by", "revoked_at"])
			.execute();
		expect(rows.find((row) => row.created_by === users.contributor.id)?.revoked_at).not.toBeNull();
		expect(rows.find((row) => row.created_by === users.author.id)?.revoked_at).toBeNull();
	});

	it("lets editors read the lifetime settings and only admins change them", async () => {
		const read = await call(getSettings, { user: users.editor });
		expect((await read.json()).data).toEqual({ defaultLifetime: 604_800, maxLifetime: 2_592_000 });

		const body = { defaultLifetime: 86_400, maxLifetime: 604_800 };
		const denied = await call(putSettings, { user: users.editor, method: "PUT", body });
		expect(denied.status).toBe(403);
		const saved = await call(putSettings, { user: users.admin, method: "PUT", body });
		expect(saved.status).toBe(200);

		const tooLong = await call(createEntryLink, {
			user: users.admin,
			method: "POST",
			params: entryParams(),
			body: { expiresIn: "14d" },
		});
		expect(tooLong.status).toBe(400);
	});
});
