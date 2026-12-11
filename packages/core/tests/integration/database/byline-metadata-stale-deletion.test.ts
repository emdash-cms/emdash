import { sql, type Kysely } from "kysely";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { Database } from "../../../src/database/types.js";
import {
	deleteActivatedMediaUsageCollection,
	executeLocalCollectionDeletionGuard,
	MediaUsageCollectionDeletionRepository,
} from "../../../src/media/usage/collection-deletion.js";
import { SchemaRegistry } from "../../../src/schema/registry.js";
import { setupTestDatabase, teardownTestDatabase } from "../../utils/test-db.js";

const adapter = vi.hoisted(() => ({ execute: vi.fn() }));
vi.mock("virtual:emdash/dialect", () => ({ executeCollectionDeletionGuard: adapter.execute }));
let db: Kysely<Database>;
beforeEach(async () => {
	db = await setupTestDatabase();
	adapter.execute.mockImplementation((_config, input) =>
		executeLocalCollectionDeletionGuard(db, input),
	);
});
afterEach(async () => {
	await teardownTestDatabase(db);
});

it("fences stale adapter deletion before it can tear down a recreated slug", async () => {
	const collectionSlug = "reused";
	const registry = new SchemaRegistry(db);
	const oldCollection = await registry.createCollection({
		slug: collectionSlug,
		label: "Reused",
	});
	const oldCollectionId = oldCollection.id;

	await sql`
		INSERT INTO _emdash_media_usage_collection_deletions
			(collection_id, collection_slug, force_delete, state, phase, next_attempt_at,
			 lease_token, lease_expires_at)
		VALUES
			(${oldCollectionId}, ${collectionSlug}, 1, 'leased', 'table',
			 '2099-01-01T00:00:00.000Z', 'old-owner', '2099-01-01T00:00:00.000Z')
	`.execute(db);

	const oldRecord = await new MediaUsageCollectionDeletionRepository(db).findBySlug(collectionSlug);
	if (!oldRecord) throw new Error("expected the stale deletion tombstone");

	let releasePaused!: () => void;
	const paused = new Promise<void>((resolve) => {
		releasePaused = resolve;
	});
	let signalPaused!: () => void;
	const readPaused = new Promise<void>((resolve) => {
		signalPaused = resolve;
	});
	let pausedQueryId: object | undefined;
	const executor = db.getExecutor();
	const decorated = db.withPlugin({
		transformQuery(args) {
			const compiled = executor.compileQuery(args.node, args.queryId);
			if (
				pausedQueryId === undefined &&
				compiled.sql
					.toLowerCase()
					.includes('select * from "_emdash_media_usage_collection_deletions"') &&
				compiled.sql.includes('"collection_slug"')
			) {
				pausedQueryId = args.queryId;
			}
			return args.node;
		},
		async transformResult(args) {
			if (args.queryId === pausedQueryId) {
				signalPaused();
				await paused;
			}
			return args.result;
		},
	});

	const worker = deleteActivatedMediaUsageCollection(
		decorated,
		{ collectionSlug, collectionId: oldCollectionId, forceDelete: true },
		{ claimed: { ...oldRecord, leaseToken: "old-owner" } },
	);

	try {
		await readPaused;

		await sql`DROP TABLE IF EXISTS ${sql.ref(`ec_${collectionSlug}`)}`.execute(db);
		await db.deleteFrom("_emdash_collections").where("id", "=", oldCollection.id).execute();
		await db
			.deleteFrom("_emdash_media_usage_collection_deletions")
			.where("collection_id", "=", oldCollectionId)
			.execute();

		const replacement = await registry.createCollection({ slug: collectionSlug, label: "Reused" });
		expect(replacement.id).not.toBe(oldCollection.id);

		releasePaused();
		await expect(worker).rejects.toThrow(/table fence/i);

		await sql`
			INSERT INTO ${sql.ref(`ec_${collectionSlug}`)}
				(id, slug, status, locale, translation_group)
			VALUES ('replacement-entry', 'replacement-entry', 'published', 'en', 'replacement-entry')
		`.execute(db);
		await db
			.insertInto("_emdash_bylines")
			.values({
				id: "old-byline",
				slug: "old-byline",
				display_name: "Old byline",
				translation_group: "old-byline",
				is_guest: 0,
				bio: null,
				avatar_media_id: null,
				website_url: null,
				user_id: null,
				locale: "en",
			})
			.execute();
		await sql`
			INSERT INTO _emdash_content_bylines
				(id, collection_slug, content_id, byline_id, sort_order)
			VALUES ('replacement-credit', ${collectionSlug}, 'replacement-entry', 'old-byline', 0)
		`.execute(db);
		const publishedCredit = await db
			.selectFrom("_emdash_content_bylines")
			.select("content_status")
			.where("id", "=", "replacement-credit")
			.executeTakeFirstOrThrow();
		expect(publishedCredit.content_status).toBe("published");

		await sql`
			UPDATE ${sql.ref(`ec_${collectionSlug}`)} SET status = 'draft' WHERE id = 'replacement-entry'
		`.execute(db);
		const credit = await db
			.selectFrom("_emdash_content_bylines")
			.select("content_status")
			.where("id", "=", "replacement-credit")
			.executeTakeFirstOrThrow();
		expect(credit.content_status).toBe("draft");
	} finally {
		releasePaused();
		await worker.catch(() => undefined);
	}
});
