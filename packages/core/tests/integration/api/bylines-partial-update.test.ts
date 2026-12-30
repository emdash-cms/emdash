import { Role } from "@emdash-cms/auth";
import type { APIContext } from "astro";
import type { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
	GET as getById,
	PUT as putById,
} from "../../../src/astro/routes/api/admin/bylines/[id]/index.js";
import { resetBylineFieldDefsCacheForTests } from "../../../src/bylines/field-defs-cache.js";
import { BylineRepository } from "../../../src/database/repositories/byline.js";
import { MediaRepository } from "../../../src/database/repositories/media.js";
import { UserRepository } from "../../../src/database/repositories/user.js";
import type { Database } from "../../../src/database/types.js";
import { HookPipeline } from "../../../src/plugins/hooks.js";
import { BylineSchemaRegistry } from "../../../src/schema/byline-registry.js";
import { setupTestDatabase, teardownTestDatabase } from "../../utils/test-db.js";

interface BylineResponse {
	data: {
		id: string;
		slug: string;
		displayName: string;
		bio: string | null;
		avatarMediaId: string | null;
		websiteUrl: string | null;
		userId: string | null;
		isGuest: boolean;
		customFields?: Record<string, unknown>;
	};
}

const admin = { id: "admin", role: Role.ADMIN };

function request(method: "GET" | "PUT", id: string, body?: unknown): Request {
	return new Request(`http://localhost/_emdash/api/admin/bylines/${id}`, {
		method,
		headers: {
			...(body === undefined ? {} : { "Content-Type": "application/json" }),
			"X-EmDash-Request": "1",
		},
		...(body === undefined ? {} : { body: JSON.stringify(body) }),
	});
}

function context(db: Kysely<Database>, id: string, req: Request): APIContext {
	return {
		params: { id },
		url: new URL(req.url),
		request: req,
		locals: {
			emdash: { db, hooks: new HookPipeline([], { db }), config: {} },
			user: admin,
		},
		// eslint-disable-next-line typescript/no-unsafe-type-assertion -- minimal Astro context for route integration tests
	} as unknown as APIContext;
}

async function responseData(response: Response): Promise<BylineResponse["data"]> {
	return ((await response.json()) as BylineResponse).data;
}

describe("PUT /admin/bylines/{id} partial updates", () => {
	let db: Kysely<Database>;
	let bylineId: string;
	let original: BylineResponse["data"];

	beforeEach(async () => {
		resetBylineFieldDefsCacheForTests();
		db = await setupTestDatabase();

		const user = await new UserRepository(db).create({
			email: "byline-user@example.com",
			name: "Byline User",
			role: "author",
		});
		const media = await new MediaRepository(db).create({
			filename: "avatar.jpg",
			mimeType: "image/jpeg",
			size: 128,
			storageKey: "avatars/avatar.jpg",
		});
		await new BylineSchemaRegistry(db).createField({
			slug: "job_title",
			label: "Job title",
			type: "string",
			translatable: true,
		});

		const byline = await new BylineRepository(db).create({
			slug: "jane-doe",
			displayName: "Jane Doe",
			bio: "Original bio",
			avatarMediaId: media.id,
			websiteUrl: "https://jane.example.com",
			userId: user.id,
			isGuest: false,
			customFields: { job_title: "Editor" },
		});
		bylineId = byline.id;
		original = {
			id: byline.id,
			slug: byline.slug,
			displayName: byline.displayName,
			bio: byline.bio,
			avatarMediaId: byline.avatarMediaId,
			websiteUrl: byline.websiteUrl,
			userId: byline.userId,
			isGuest: byline.isGuest,
			customFields: byline.customFields,
		};
	});

	afterEach(async () => {
		await teardownTestDatabase(db);
	});

	it.each([
		["displayName", { displayName: "Jane Updated" }, { displayName: "Jane Updated" }],
		[
			"customFields",
			{ customFields: { job_title: "Senior editor" } },
			{ customFields: { job_title: "Senior editor" } },
		],
	] as const)("preserves omitted fields for a %s-only update", async (_name, body, expected) => {
		const putResponse = await putById(context(db, bylineId, request("PUT", bylineId, body)));
		expect(putResponse.status).toBe(200);
		const putData = await responseData(putResponse);
		const getResponse = await getById(context(db, bylineId, request("GET", bylineId)));
		expect(getResponse.status).toBe(200);
		const getData = await responseData(getResponse);

		for (const data of [putData, getData]) {
			expect(data).toMatchObject({
				...original,
				...expected,
			});
		}
	});

	it.each(["bio", "avatarMediaId", "websiteUrl", "userId"] as const)(
		"explicit null clears only %s",
		async (field) => {
			const putResponse = await putById(
				context(db, bylineId, request("PUT", bylineId, { [field]: null })),
			);
			expect(putResponse.status).toBe(200);
			const putData = await responseData(putResponse);
			const getResponse = await getById(context(db, bylineId, request("GET", bylineId)));
			expect(getResponse.status).toBe(200);
			const getData = await responseData(getResponse);

			for (const data of [putData, getData]) {
				expect(data).toMatchObject({ ...original, [field]: null });
			}
		},
	);

	it("updates supplied bio and website while preserving other fields", async () => {
		const body = { bio: "Updated bio", websiteUrl: "https://new.example.com" };
		const putResponse = await putById(context(db, bylineId, request("PUT", bylineId, body)));
		expect(putResponse.status).toBe(200);
		const putData = await responseData(putResponse);
		const getResponse = await getById(context(db, bylineId, request("GET", bylineId)));
		expect(getResponse.status).toBe(200);
		const getData = await responseData(getResponse);

		for (const data of [putData, getData]) {
			expect(data).toMatchObject({
				...original,
				bio: body.bio,
				websiteUrl: body.websiteUrl,
			});
		}
	});
});
