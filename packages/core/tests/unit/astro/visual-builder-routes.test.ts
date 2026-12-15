/**
 * The visual builder API routes. A real publish goes through the request's
 * route cache, a draft save never publishes, and the server checks the role.
 */

import { Role } from "@emdash-cms/auth";
import type { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PUT, GET } from "../../../src/astro/routes/api/visual-builder/layout.js";
import { POST } from "../../../src/astro/routes/api/visual-builder/publish.js";
import { layoutTag } from "../../../src/cache/chrome-tags.js";
import type { Database } from "../../../src/database/types.js";
import { createTestRuntime, handlersFromRuntime } from "../../utils/mcp-runtime.js";
import { setupTestDatabase, teardownTestDatabase } from "../../utils/test-db.js";

interface ApiBody {
	data?: { document?: unknown };
	error?: { code?: string };
}

async function bodyOf(response: Response): Promise<ApiBody> {
	const body: ApiBody = await response.json();
	return body;
}

const EDITOR = { id: "u-editor", role: Role.EDITOR };
const CONTRIBUTOR = { id: "u-contributor", role: Role.CONTRIBUTOR };

function document(text: string) {
	return {
		sections: [
			{
				style: { base: {} },
				columns: [
					{
						share: 12,
						blocks: [{ type: "heading", text, level: 1, style: { base: {} } }],
					},
				],
			},
		],
	};
}

describe("visual builder routes", () => {
	let db: Kysely<Database>;

	beforeEach(async () => {
		db = await setupTestDatabase();
		for (const user of [EDITOR, CONTRIBUTOR]) {
			await db
				.insertInto("users")
				.values({ id: user.id, email: `${user.id}@example.com`, role: user.role })
				.execute();
		}
	});

	afterEach(async () => {
		await teardownTestDatabase(db);
	});

	function context(user: typeof EDITOR | null, request: Request) {
		const invalidate = vi.fn().mockResolvedValue(undefined);
		return {
			request,
			url: new URL(request.url),
			locals: { emdash: handlersFromRuntime(createTestRuntime(db)), user },
			cache: { enabled: true, invalidate },
			invalidate,
		};
	}

	function put(user: typeof EDITOR | null, body: unknown) {
		const ctx = context(
			user,
			new Request("http://localhost/_emdash/api/visual-builder/layout", {
				method: "PUT",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(body),
			}),
		);
		return { ctx, response: PUT(ctx as unknown as Parameters<typeof PUT>[0]) };
	}

	function publish(user: typeof EDITOR | null, body: unknown) {
		const ctx = context(
			user,
			new Request("http://localhost/_emdash/api/visual-builder/publish", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(body),
			}),
		);
		return { ctx, response: POST(ctx as unknown as Parameters<typeof POST>[0]) };
	}

	function read(user: typeof EDITOR | null, query: string) {
		const ctx = context(
			user,
			new Request(`http://localhost/_emdash/api/visual-builder/layout?${query}`),
		);
		return GET(ctx as unknown as Parameters<typeof GET>[0]);
	}

	it("saves a draft without publishing it or purging the cache", async () => {
		const save = put(EDITOR, { target: { kind: "header" }, locale: "en", document: document("v1") });
		expect((await save.response).status).toBe(200);
		expect(save.ctx.invalidate).not.toHaveBeenCalled();

		const row = await db
			.selectFrom("_emdash_layout_documents")
			.select(["live_revision_id", "draft_revision_id"])
			.where("kind", "=", "header")
			.executeTakeFirstOrThrow();
		expect(row.live_revision_id).toBeNull();
		expect(row.draft_revision_id).not.toBeNull();
	});

	it("publishes through the request cache so pages cached with the header are purged", async () => {
		await put(EDITOR, { target: { kind: "header" }, locale: "en", document: document("v1") })
			.response;

		const published = publish(EDITOR, { target: { kind: "header" }, locale: "en" });
		expect((await published.response).status).toBe(200);
		expect(published.ctx.invalidate).toHaveBeenCalledWith({ tags: [layoutTag("header", "en")] });
	});

	it("reads back the draft the canvas saved", async () => {
		await put(EDITOR, { target: { kind: "footer" }, locale: "en", document: document("bye") })
			.response;

		const response = await read(EDITOR, "kind=footer&locale=en");
		expect((await bodyOf(response)).data?.document).toEqual(document("bye"));
	});

	it("rejects a Contributor saving or publishing a header", async () => {
		const save = put(CONTRIBUTOR, {
			target: { kind: "header" },
			locale: "en",
			document: document("v1"),
		});
		expect((await save.response).status).toBe(403);

		const published = publish(CONTRIBUTOR, { target: { kind: "header" }, locale: "en" });
		expect((await published.response).status).toBe(403);
		expect(published.ctx.invalidate).not.toHaveBeenCalled();
	});

	it("rejects a document with an unsafe button URL", async () => {
		const unsafe = document("x");
		unsafe.sections[0]!.columns[0]!.blocks.push({
			type: "button",
			label: "Go",
			url: "javascript:alert(1)",
			newTab: false,
			style: { base: {} },
		} as never);

		const save = put(EDITOR, { target: { kind: "header" }, locale: "en", document: unsafe });
		const response = await save.response;
		expect(response.status).toBe(400);
		expect((await bodyOf(response)).error?.code).toBe("INVALID_LAYOUT");
	});

	it("answers 409 when there is no draft to publish", async () => {
		const published = publish(EDITOR, { target: { kind: "footer" }, locale: "en" });
		expect((await published.response).status).toBe(409);
	});
});
