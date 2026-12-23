import { Role } from "@emdash-cms/auth";
import type { APIContext } from "astro";
import type { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { GET as translationsRoute } from "../../../src/astro/routes/api/content/[collection]/[id]/translations.js";
import { ContentRepository } from "../../../src/database/repositories/content.js";
import type { Database } from "../../../src/database/types.js";
import { createTestRuntime, handlersFromRuntime } from "../../utils/mcp-runtime.js";
import { setupTestDatabaseWithCollections, teardownTestDatabase } from "../../utils/test-db.js";

const SUBSCRIBER = { id: "user_subscriber", role: Role.SUBSCRIBER };

describe("content translations for a user without draft access", () => {
	let db: Kysely<Database>;
	let en: string;

	beforeEach(async () => {
		db = await setupTestDatabaseWithCollections();
		const repo = new ContentRepository(db);
		const published = await repo.create({
			type: "post",
			slug: "shared",
			locale: "en",
			status: "published",
			data: { title: "Shared" },
		});
		en = published.id;
		await repo.create({
			type: "post",
			slug: "shared",
			locale: "fr",
			status: "draft",
			translationOf: en,
			data: { title: "Partagé" },
		});
	});

	afterEach(async () => {
		await teardownTestDatabase(db);
	});

	async function get(id: string, locale?: string) {
		const url = new URL(`http://localhost/_emdash/api/content/post/${id}/translations`);
		if (locale) url.searchParams.set("locale", locale);
		const response = await translationsRoute({
			params: { collection: "post", id },
			url,
			request: new Request(url),
			locals: { emdash: handlersFromRuntime(createTestRuntime(db)), user: SUBSCRIBER },
		} as unknown as APIContext);
		const body = (await response.json()) as {
			data?: { translations: Array<{ id: string; locale: string }> };
		};
		return { status: response.status, locales: body.data?.translations.map((t) => t.locale) };
	}

	it("is not found when the slug and locale name an unpublished translation", async () => {
		expect(await get("shared", "fr")).toEqual({ status: 404, locales: undefined });
	});

	it("lists the published translations when the slug and locale name a published one", async () => {
		expect(await get("shared", "en")).toEqual({ status: 200, locales: ["en"] });
		expect(await get("shared")).toEqual({ status: 200, locales: ["en"] });
		expect(await get(en)).toEqual({ status: 200, locales: ["en"] });
	});
});
