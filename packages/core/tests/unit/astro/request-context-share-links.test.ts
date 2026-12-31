import { Role } from "@emdash-cms/auth";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("astro:middleware", () => ({
	defineMiddleware: (handler: unknown) => handler,
}));
vi.mock("virtual:emdash/config", () => ({ default: {} }));
vi.mock("astro:content", async () => {
	const { emdashLoader } = await import("../../../src/loader.js");
	const loader = emdashLoader();
	return {
		getLiveEntry: async (_name: string, filter: never) => {
			const entry = await loader.loadEntry!({ filter });
			return entry && !("error" in entry) ? { entry, cacheHint: {} } : { entry: undefined };
		},
	};
});

import type { Kysely } from "kysely";

import {
	handlePreviewLinkCreate,
	handlePreviewLinkRevoke,
} from "../../../src/api/handlers/preview-links.js";
import onRequest from "../../../src/astro/middleware/request-context.js";
import { resolveSecretsCached } from "../../../src/config/secrets.js";
import { ContentRepository } from "../../../src/database/repositories/content.js";
import { PreviewLinkRepository } from "../../../src/database/repositories/preview-links.js";
import { RevisionRepository } from "../../../src/database/repositories/revision.js";
import type { Database } from "../../../src/database/types.js";
import { waitForDeferredTasks } from "../../../src/deferred-tasks.js";
import { generatePreviewToken } from "../../../src/preview/tokens.js";
import { getEmDashEntry } from "../../../src/query.js";
import { runWithContext } from "../../../src/request-context.js";
import { createPostFixture } from "../../utils/fixtures.js";
import { setupTestDatabaseWithCollections, teardownTestDatabase } from "../../utils/test-db.js";

const creator = { id: "creator", role: Role.AUTHOR };

describe("share links in the request context middleware", () => {
	let db: Kysely<Database>;
	let postId: string;

	beforeEach(async () => {
		db = await setupTestDatabaseWithCollections();
		await db
			.insertInto("users")
			.values({
				id: creator.id,
				email: "creator@example.com",
				role: creator.role,
				email_verified: 1,
			})
			.execute();
		const content = new ContentRepository(db);
		const created = await content.create(
			createPostFixture({ slug: "first", data: { title: "First live" } }),
		);
		await content.publish("post", created.id);
		const revision = await new RevisionRepository(db).create({
			collection: "post",
			entryId: created.id,
			data: { title: "First draft" },
		});
		await content.setDraftRevision("post", created.id, revision.id);
		postId = created.id;
	});

	afterEach(async () => {
		await teardownTestDatabase(db);
	});

	async function shareLink(expiresIn?: string) {
		const { previewSecret } = await resolveSecretsCached(db);
		const result = await handlePreviewLinkCreate(db, {
			entry: { collection: "post", entryId: postId, path: "/posts/first" },
			actor: creator,
			secret: previewSecret,
			expiresIn,
		});
		if (!result.success) throw new Error(result.error.message);
		const token = new URL(result.data.link.url, "http://localhost").searchParams.get("_preview")!;
		return { id: result.data.link.id, token };
	}

	async function open(
		token: string,
		opts: { document?: boolean; user?: { id: string; role: number } } = {},
	) {
		const url = new URL(`https://example.com/posts/first?_preview=${encodeURIComponent(token)}`);
		const headers = new Headers(opts.document ? { "Sec-Fetch-Dest": "document" } : {});
		const cache = { set: vi.fn() };
		const context = {
			request: new Request(url, { headers }),
			url,
			cookies: { get: vi.fn(() => undefined), set: vi.fn() },
			locals: { user: opts.user ?? null, emdash: { db } },
			cache,
			isPrerendered: false,
		} as unknown as Parameters<typeof onRequest>[0];
		const response = await runWithContext({ editMode: false, db }, () =>
			onRequest(context, async () => {
				const { entry } = await getEmDashEntry("post", "first");
				return new Response(String(entry?.data.title), {
					headers: { "content-type": "text/plain" },
				});
			}),
		);
		return { response, cache };
	}

	it("shows the draft for an active link and counts the visit", async () => {
		const link = await shareLink();

		const { response } = await open(link.token, { document: true });

		expect(await response.text()).toBe("First draft");
		expect(response.headers.get("Cache-Control")).toBe("private, no-store");
		await vi.waitFor(async () => {
			expect((await new PreviewLinkRepository(db).findById(link.id))?.viewCount).toBe(1);
		});
	});

	it("doesn't count a visit from someone who can already read drafts", async () => {
		const link = await shareLink();

		await open(link.token, { document: true, user: { id: "editor", role: Role.EDITOR } });
		await waitForDeferredTasks();

		expect((await new PreviewLinkRepository(db).findById(link.id))?.viewCount).toBe(0);
	});

	it("tells a visitor the link was turned off instead of showing the published page", async () => {
		const link = await shareLink();
		await handlePreviewLinkRevoke(db, { linkId: link.id, actor: creator });

		const { response, cache } = await open(link.token, { document: true });

		expect(response.status).toBe(410);
		expect(response.headers.get("Cache-Control")).toBe("private, no-store");
		expect(response.headers.get("X-Robots-Tag")).toBe("noindex");
		expect(cache.set).toHaveBeenCalledWith(false);
		const html = await response.text();
		expect(html).toContain("This preview link was turned off");
		expect(html).not.toContain("First live");
		expect(html).not.toContain("/_emdash/admin/content/");
	});

	it("says an expired link has expired, and gives signed-in team members a way back", async () => {
		const { previewSecret } = await resolveSecretsCached(db);
		const token = await generatePreviewToken({
			contentId: `post:${postId}`,
			secret: previewSecret,
			expiresIn: -60,
		});

		const { response } = await open(token, {
			document: true,
			user: { id: "contributor", role: Role.CONTRIBUTOR },
		});

		expect(response.status).toBe(410);
		const html = await response.text();
		expect(html).toContain("This preview link has expired");
		expect(html).toContain(`/_emdash/admin/content/post/${postId}`);
	});

	it("serves the published page to requests that aren't a browser opening the page", async () => {
		const link = await shareLink();
		await handlePreviewLinkRevoke(db, { linkId: link.id, actor: creator });

		const { response } = await open(link.token);

		expect(response.status).toBe(200);
		expect(await response.text()).toBe("First live");
	});

	it("serves the published page for a malformed token", async () => {
		const { response } = await open("pl_not-a-link", { document: true });

		expect(response.status).toBe(200);
		expect(await response.text()).toBe("First live");
	});
});
