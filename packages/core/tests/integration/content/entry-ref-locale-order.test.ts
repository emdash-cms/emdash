import { Role } from "@emdash-cms/auth";
import type { APIContext, APIRoute } from "astro";
import { sql, type Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
	DELETE as deleteRoute,
	PUT as updateRoute,
} from "../../../src/astro/routes/api/content/[collection]/[id].js";
import { DELETE as permanentDeleteRoute } from "../../../src/astro/routes/api/content/[collection]/[id]/permanent.js";
import { ContentRepository } from "../../../src/database/repositories/content.js";
import type { Database } from "../../../src/database/types.js";
import type { EmDashRuntime } from "../../../src/emdash-runtime.js";
import { createTestRuntime, handlersFromRuntime } from "../../utils/mcp-runtime.js";
import { setupTestDatabaseWithCollections, teardownTestDatabase } from "../../utils/test-db.js";

const ADMIN = { id: "user_admin", role: Role.ADMIN };

describe("an ID or slug given with a locale", () => {
	let db: Kysely<Database>;
	let runtime: EmDashRuntime;
	let repo: ContentRepository;

	beforeEach(async () => {
		db = await setupTestDatabaseWithCollections();
		runtime = createTestRuntime(db);
		repo = new ContentRepository(db);
	});

	afterEach(async () => {
		await teardownTestDatabase(db);
	});

	/** Creates a post, then gives it `id` and `slug` directly, as a seed can. */
	async function row(label: string, locale: string, values: { id?: string; slug: string }) {
		const item = await repo.create({
			type: "post",
			slug: `${label}-fixture`,
			locale,
			data: { title: label },
			authorId: ADMIN.id,
		});
		const id = values.id ?? item.id;
		await sql`UPDATE ec_post SET id = ${id}, slug = ${values.slug} WHERE id = ${item.id}`.execute(
			db,
		);
		return id;
	}

	function call(route: APIRoute, method: string, id: string, locale: string, body?: unknown) {
		const url = new URL(`http://localhost/_emdash/api/content/post/${id}?locale=${locale}`);
		const context = {
			params: { collection: "post", id },
			request: new Request(url, {
				method,
				headers: { "Content-Type": "application/json", "X-EmDash-Request": "1" },
				body: body === undefined ? undefined : JSON.stringify(body),
			}),
			url,
			locals: { emdash: handlersFromRuntime(runtime), user: ADMIN },
			cache: { enabled: false },
		} as unknown as APIContext;
		return route(context);
	}

	/** The ID of the entry a successful save names. */
	async function savedId(response: Response) {
		expect(response.status).toBe(200);
		return ((await response.json()) as { data: { item: { id: string } } }).data.item.id;
	}

	describe("an ID in one locale and the same value as a slug in the given locale", () => {
		let fr: string;

		beforeEach(async () => {
			await row("en", "en", { id: "home", slug: "accueil-en" });
			fr = await row("fr", "fr", { slug: "home" });
		});

		it("deletes the slug's entry", async () => {
			expect((await call(deleteRoute, "DELETE", "home", "fr")).status).toBe(200);

			expect(await repo.isTrashed("post", fr)).toBe(true);
			expect(await repo.isTrashed("post", "home")).toBe(false);
		});

		it("updates the slug's entry", async () => {
			const response = await call(updateRoute, "PUT", "home", "fr", { data: { title: "changed" } });

			expect(await savedId(response)).toBe(fr);
		});

		it("permanently deletes the slug's entry", async () => {
			await sql`UPDATE ec_post SET deleted_at = ${new Date().toISOString()}`.execute(db);

			expect((await call(permanentDeleteRoute, "DELETE", "home", "fr")).status).toBe(200);

			expect(await repo.findByIdIncludingTrashed("post", fr)).toBeNull();
			expect(await repo.findByIdIncludingTrashed("post", "home")).not.toBeNull();
		});
	});

	it("updates the entry with that ID over another entry with that slug in the same locale", async () => {
		await row("by-id", "en", { id: "home-page", slug: "start" });
		await row("by-slug", "en", { slug: "home-page" });

		const response = await call(updateRoute, "PUT", "home-page", "en", {
			data: { title: "changed" },
		});

		expect(await savedId(response)).toBe("home-page");
	});

	it("updates the entry with that ID when it is in another locale and no slug matches", async () => {
		await row("en", "en", { id: "home", slug: "accueil-en" });

		const response = await call(updateRoute, "PUT", "home", "fr", { data: { title: "changed" } });

		expect(await savedId(response)).toBe("home");
	});
});
