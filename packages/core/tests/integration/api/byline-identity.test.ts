/**
 * Byline identity fields (jobTitle/profileLinks) and user-linked profile
 * inheritance.
 */

import { Role } from "@emdash-cms/auth";
import type { APIContext } from "astro";
import type { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
	GET as getById,
	PUT as putById,
} from "../../../src/astro/routes/api/admin/bylines/[id]/index.js";
import { POST as createTranslation } from "../../../src/astro/routes/api/admin/bylines/[id]/translations.js";
import { POST as createByline } from "../../../src/astro/routes/api/admin/bylines/index.js";
import { resetBylineFieldDefsCacheForTests } from "../../../src/bylines/field-defs-cache.js";
import { BylineRepository } from "../../../src/database/repositories/byline.js";
import { UserRepository } from "../../../src/database/repositories/user.js";
import type { Database } from "../../../src/database/types.js";
import { setI18nConfig } from "../../../src/i18n/config.js";
import { HookPipeline } from "../../../src/plugins/hooks.js";
import { setupTestDatabase, teardownTestDatabase } from "../../utils/test-db.js";

interface BylineResponse {
	data: {
		id: string;
		slug: string;
		displayName: string;
		jobTitle: string | null;
		profileLinks?: Array<{
			id: string;
			platform: string;
			label?: string;
			value: string;
			sameAs: boolean;
			relMe: boolean;
		}> | null;
		userId: string | null;
		isGuest: boolean;
		locale: string;
	};
	error?: { code: string; message: string };
}

const admin = { id: "admin-1", role: Role.ADMIN };

function buildContext(opts: {
	db: Kysely<Database>;
	request: Request;
	params?: Record<string, string>;
}): APIContext {
	return {
		params: opts.params ?? {},
		url: new URL(opts.request.url),
		request: opts.request,
		locals: {
			emdash: { db: opts.db, hooks: new HookPipeline([], { db: opts.db }), config: {} },
			user: admin,
		},
		// eslint-disable-next-line typescript/no-unsafe-type-assertion -- minimal stub for route tests
	} as unknown as APIContext;
}

function jsonReq(url: string, method: "GET" | "POST" | "PUT", body?: unknown): Request {
	return new Request(url, {
		method,
		headers: {
			...(body === undefined ? {} : { "Content-Type": "application/json" }),
			"X-EmDash-Request": "1",
		},
		...(body === undefined ? {} : { body: JSON.stringify(body) }),
	});
}

async function readJson<T>(response: Response): Promise<T> {
	return (await response.json()) as T;
}

describe("byline identity fields", () => {
	let db: Kysely<Database>;

	beforeEach(async () => {
		resetBylineFieldDefsCacheForTests();
		db = await setupTestDatabase();
		setI18nConfig({ defaultLocale: "en", locales: ["en", "fr"] });
	});

	afterEach(async () => {
		setI18nConfig(null);
		await teardownTestDatabase(db);
	});

	it("creates and updates guest byline identity fields", async () => {
		const createRes = await createByline(
			buildContext({
				db,
				request: jsonReq("http://localhost/_emdash/api/admin/bylines", "POST", {
					slug: "guest-author",
					displayName: "Guest Author",
					isGuest: true,
					jobTitle: "Contributor",
					profileLinks: [
						{
							id: "mastodon-1",
							platform: "mastodon",
							value: "https://mastodon.social/@guest",
							sameAs: true,
							relMe: true,
						},
					],
				}),
			}),
		);
		expect(createRes.status).toBe(201);
		const created = await readJson<BylineResponse>(createRes);
		expect(created.data.jobTitle).toBe("Contributor");
		expect(created.data.profileLinks).toEqual([
			{
				id: "mastodon-1",
				platform: "mastodon",
				label: "Mastodon",
				value: "https://mastodon.social/@guest",
				sameAs: true,
				relMe: true,
			},
		]);

		const updateRes = await putById(
			buildContext({
				db,
				params: { id: created.data.id },
				request: jsonReq(`http://localhost/_emdash/api/admin/bylines/${created.data.id}`, "PUT", {
					jobTitle: "Senior Contributor",
					profileLinks: [
						{
							id: "github-1",
							platform: "github",
							value: "https://github.com/guest-author",
							sameAs: true,
							relMe: false,
						},
					],
				}),
			}),
		);
		expect(updateRes.status).toBe(200);
		const updated = await readJson<BylineResponse>(updateRes);
		expect(updated.data.jobTitle).toBe("Senior Contributor");
		expect(updated.data.profileLinks?.[0]).toMatchObject({
			platform: "github",
			value: "https://github.com/guest-author",
			sameAs: true,
			relMe: false,
		});

		const getRes = await getById(
			buildContext({
				db,
				params: { id: created.data.id },
				request: jsonReq(`http://localhost/_emdash/api/admin/bylines/${created.data.id}`, "GET"),
			}),
		);
		expect(getRes.status).toBe(200);
		const fetched = await readJson<BylineResponse>(getRes);
		expect(fetched.data.jobTitle).toBe("Senior Contributor");
		expect(fetched.data.profileLinks?.[0]?.platform).toBe("github");
	});

	it("returns user profile links for a linked byline", async () => {
		const users = new UserRepository(db);
		const user = await users.create({
			email: "ada@example.com",
			name: "Ada",
			role: "author",
			profileLinks: [
				{
					id: "github-ada",
					platform: "github",
					value: "https://github.com/ada",
					sameAs: true,
					relMe: true,
				},
			],
		});

		const bylines = new BylineRepository(db);
		const byline = await bylines.create({
			slug: "ada",
			displayName: "Ada Lovelace",
			userId: user.id,
			isGuest: false,
			jobTitle: "Mathematician",
			profileLinks: [
				{
					id: "stale",
					platform: "custom",
					label: "Old",
					value: "https://example.com/old",
					sameAs: false,
					relMe: false,
				},
			],
		});

		const getRes = await getById(
			buildContext({
				db,
				params: { id: byline.id },
				request: jsonReq(`http://localhost/_emdash/api/admin/bylines/${byline.id}`, "GET"),
			}),
		);
		expect(getRes.status).toBe(200);
		const fetched = await readJson<BylineResponse>(getRes);
		expect(fetched.data.jobTitle).toBe("Mathematician");
		expect(fetched.data.profileLinks).toEqual([
			{
				id: "github-ada",
				platform: "github",
				label: "GitHub",
				value: "https://github.com/ada",
				sameAs: true,
				relMe: true,
			},
		]);
	});

	it("creates a translation with explicit identity fields", async () => {
		const bylines = new BylineRepository(db);
		const source = await bylines.create({
			slug: "guest-author",
			displayName: "Guest Author",
			isGuest: true,
			jobTitle: "Contributor",
			profileLinks: [
				{
					id: "site-1",
					platform: "custom",
					label: "Site",
					value: "https://example.com",
					sameAs: true,
					relMe: false,
				},
			],
			locale: "en",
		});

		const res = await createTranslation(
			buildContext({
				db,
				params: { id: source.id },
				request: jsonReq(
					`http://localhost/_emdash/api/admin/bylines/${source.id}/translations`,
					"POST",
					{
						locale: "fr",
						displayName: "Auteur invite",
						jobTitle: "Contributrice",
						profileLinks: [
							{
								id: "site-fr",
								platform: "custom",
								label: "Site",
								value: "https://example.fr",
								sameAs: true,
								relMe: false,
							},
						],
					},
				),
			}),
		);
		expect(res.status).toBe(201);
		const created = await readJson<BylineResponse>(res);
		expect(created.data.locale).toBe("fr");
		expect(created.data.jobTitle).toBe("Contributrice");
		expect(created.data.profileLinks?.[0]?.value).toBe("https://example.fr");
	});
});
